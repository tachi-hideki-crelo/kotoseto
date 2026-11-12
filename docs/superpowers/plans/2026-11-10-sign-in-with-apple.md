# Sign in with Apple Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let people register and sign in with Apple on iOS (native sheet), Web and Android (browser OAuth), and revoke Apple's tokens when they delete their account.

**Architecture:** Better Auth's built-in `apple` provider handles the Web/Android OAuth callback and the iOS ID-token sign-in. A new `packages/auth/src/apple.ts` owns everything Apple-specific that Better Auth does not: the ES256 client secret, the native authorization-code exchange (so iOS accounts have a refresh token to revoke), and the revoke call. The login button appears only when all four Apple secrets are set, reported by `/api/config` as `appleReady`.

**Tech Stack:** Better Auth 1.7.5 (`@better-auth/core` apple provider), `jose` 6.2.12 (already in `bun.lock`), Hono on Cloudflare Workers, Expo SDK 57 + `expo-apple-authentication`, vitest + Miniflare.

**Spec:** `docs/superpowers/specs/2026-10-29-store-readiness-design.md`, section「2. Sign in with Apple」(and the revoke step in「4. 退会」).

## Global Constraints

- Secrets: `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `APPLE_SERVICE_ID`. If any is missing, Apple sign-in is not offered anywhere (same treatment as Google).
- iOS bundle ID / ID-token audience: `dev.crelo.kotoseto`. Web/Android OAuth client ID: the value of `APPLE_SERVICE_ID`.
- Callback: `<APP_ORIGIN>/api/auth/callback/apple` (Better Auth `basePath` is `/api/auth`). `https://appleid.apple.com` joins `trustedOrigins` (Apple uses `form_post`).
- Client secret: ES256 JWT signed with the .p8 key, `kid` = `APPLE_KEY_ID`, `iss` = `APPLE_TEAM_ID`, `aud` = `https://appleid.apple.com`, `sub` = the client ID, lifetime 1 hour, reused within one Worker until it is about to expire.
- Name: when Apple sends no name, the user's name is `ユーザー`.
- Copy (exact): Web and Android button `Appleでサインイン`. Note under the Apple button: `Apple でメールアドレスを非公開にすると、ほかの方法で登録したアカウントとは別のアカウントになります。` iOS uses the system `AppleAuthenticationButton` (Apple localizes it).
- Every login still needs the email confirmation code, including Apple (the existing session gate; do not bypass it). The review-account bypass stays limited to `/sign-in/email`.
- Testing uses the local API and test data only. Never run anything with `--remote` or against production.
- Do not change how Android looks when `appleReady` is false.
- All user-facing text is Japanese. Code, identifiers and commit messages are English.
- Verification command for the whole branch: `bun run ci:build`.

## Rulings made while planning

- **Account linking:** the spec says to merge accounts "同じメールアドレスで確認済みなら". Better Auth already links an OAuth sign-in to an existing user only when the provider verified the email and the local user's `email_verified` is 1. Adding `trustedProviders: ["google","apple"]` would skip the provider check, so an Apple "Work & School" account with an unverified email could take over an existing account. Set `account.accountLinking: { enabled: true }` with no `trustedProviders` — this is the spec's stated condition. Cost if wrong: a person whose provider did not verify the email gets a separate account instead of a merged one.
- **Native refresh token:** the spec revokes "Apple の更新トークンがあれば". Better Auth's ID-token sign-in stores no refresh token, so iOS accounts would never be revoked, and App Review requires revoking Sign in with Apple tokens on deletion. The app therefore sends Apple's one-time `authorizationCode` to a new endpoint right after signing in, and the server exchanges it for a refresh token. Cost if wrong: one extra endpoint and one request per iOS sign-in.
- **Revoke client ID:** a token must be revoked with the client ID that obtained it. Read it from the `aud` claim of the stored `account.id_token` (`dev.crelo.kotoseto` for iOS, the Services ID for Web/Android); if it cannot be read, use `APPLE_SERVICE_ID`.

## Review Focus

1. A returning Apple user (Apple sends no name the second time) keeps the name they have; it is never reset to `ユーザー`.
2. A suspended or deleted (anonymized) account signs in with Apple: suspended is refused with `ACCOUNT_SUSPENDED`; a deleted one gets a brand-new account.
3. A person cancels the iOS Apple sheet: nothing is shown as an error and the login screen stays usable.
4. The native-token endpoint receives a code whose `sub` is not the signed-in user's Apple account: nothing is stored.
5. Account deletion when the Apple secrets were removed after sign-ups: deletion completes, no revoke is attempted, and the skip is logged.

Each line has its test in the owning task (Tasks 2, 2, 6, 3, 4).

---

### Task 1: Apple helpers

**Files:**
- Create: `packages/auth/src/apple.ts`
- Modify: `packages/auth/package.json` (add `"jose": "6.2.12"`), `packages/auth/src/index.ts` (re-export)
- Test: `tests/apple-auth.test.ts`

**Interfaces:**
- Produces:
  - `export const APPLE_BUNDLE_ID = "dev.crelo.kotoseto"`
  - `export interface AppleConfig { APPLE_TEAM_ID?: string; APPLE_KEY_ID?: string; APPLE_PRIVATE_KEY?: string; APPLE_SERVICE_ID?: string }`
  - `export function appleReady(env: AppleConfig): env is Required<AppleConfig>`
  - `export function appleClientSecret(env: Required<AppleConfig>, clientId: string, now?: number): Promise<string>`
  - `export function exchangeAppleCode(env: Required<AppleConfig>, code: string): Promise<{ refreshToken: string; idToken: string; sub: string }>` — throws `Error("AppleExchangeFailed")` on any non-200 or missing field
  - `export function revokeAppleToken(env: Required<AppleConfig>, input: { token: string; hint: "refresh_token" | "access_token"; clientId: string }): Promise<void>` — throws `Error("RevokeRejected")` on non-200
  - `export function appleTokenAudience(idToken: string | null): string | null`

- [ ] **Step 1: Write the failing tests** (generate a P-256 key with `crypto.subtle.generateKey`, export PKCS8 as PEM for `APPLE_PRIVATE_KEY`; stub `globalThis.fetch` with `vi.stubGlobal`)
  - `appleReady` is false when any one of the four values is missing or blank, true when all are set.
  - `appleClientSecret` returns a JWT whose header is `{ alg: "ES256", kid: APPLE_KEY_ID }` and payload has `iss` = team ID, `aud` = `"https://appleid.apple.com"`, `sub` = the given client ID, `exp - iat === 3600`; the signature verifies with the public key (`jose.jwtVerify`).
  - The same call within the hour returns the identical string; at `now` 3550 s later it returns a new one; a different `clientId` gets its own secret.
  - `APPLE_PRIVATE_KEY` written with literal `\n` sequences instead of newlines works the same.
  - `exchangeAppleCode` POSTs `application/x-www-form-urlencoded` to `https://appleid.apple.com/auth/token` with `client_id=dev.crelo.kotoseto`, `grant_type=authorization_code`, `code`, and a `client_secret` whose `sub` is `dev.crelo.kotoseto`; returns `sub` decoded from the response's `id_token`. A 400 reply rejects with `AppleExchangeFailed`.
  - `revokeAppleToken` POSTs to `https://appleid.apple.com/auth/revoke` with `client_id`, `client_secret`, `token`, `token_type_hint`; a 400 rejects with `RevokeRejected`.
  - `appleTokenAudience` returns `aud` (first element if it is an array), and `null` for `null` or a malformed token.

- [ ] **Step 2: Run** `bunx vitest run tests/apple-auth.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** with `jose` (`importPKCS8`, `SignJWT`, `decodeJwt`). Cache in a module-level `Map` keyed by `${keyId}:${clientId}`; reuse while more than 60 s remain. Every `fetch` uses `redirect: "manual"` and `AbortSignal.timeout(5000)` like `revokeToken` in `packages/api/src/account.ts`. Do not log tokens or Apple's reply.
- [ ] **Step 4: Run** the test again — Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): add Apple client secret, code exchange and revoke helpers`

### Task 2: Apple provider in Better Auth

**Files:**
- Modify: `packages/auth/src/index.ts`, `packages/api/src/context.ts` (add the four optional strings to `Env`), `packages/shared/src/auth-flow.ts` (`authConfigSchema`), `apps/server/src/index.ts` (`/api/config`, `/api/auth/*`)
- Test: `tests/apple-sign-in.test.ts` (Miniflare, same harness as `tests/auth-confirmation.test.ts`)

**Interfaces:**
- Consumes: Task 1 (`appleReady`, `appleClientSecret`, `APPLE_BUNDLE_ID`, `AppleConfig`).
- Produces:
  - `AuthConfig extends AppleConfig`; `createAuth(env, database, options: { googleRefreshAccessToken?; appleClientSecret?: string })`
  - `authConfigSchema` gains `appleReady: z.boolean().optional()` (older servers omit it; treat as false)
  - `/api/config` returns `appleReady: boolean`

- [ ] **Step 1: Write the failing tests.** Serve a test JWKS from a generated RS256 key by intercepting `https://appleid.apple.com/auth/keys` in Miniflare's outbound fetch, and sign ID tokens with `iss: "https://appleid.apple.com"`, `aud: "dev.crelo.kotoseto"`, `sub`, `email`, `email_verified: true`, `nonce` = SHA-256 hex of the raw nonce. Sign in with `POST /api/auth/sign-in/social` `{ provider: "apple", idToken: { token, nonce: raw, user? } }`.
  - `GET /api/config` has `appleReady: false` when `APPLE_PRIVATE_KEY` is unset and `true` when all four are set; with it false, `sign-in/social` for `apple` returns 404.
  - First sign-in with `user: { name: { firstName: "花子", lastName: "山田" } }` creates a user named from those parts (Better Auth's own join); without `user`, the name is `ユーザー`.
  - **Review Focus 1:** a second sign-in with the same `sub` and no `user` keeps the existing name.
  - The new session has `email_confirmed=0` (the code is still required).
  - An existing user with the same email and `email_verified=1` gets an `account` row with `provider_id='apple'` on the same `user_id`; with `email_verified=0` no account is linked and the sign-in fails.
  - **Review Focus 2:** a user with `suspended_at` set is refused with code `ACCOUNT_SUSPENDED`; after `account.delete` (anonymized user), the same Apple `sub` and email create a new user id.
  - A token with `aud` other than the bundle ID or the Services ID is rejected (401).
- [ ] **Step 2: Run** `bunx vitest run tests/apple-sign-in.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `socialProviders.apple` only when `appleReady(env)`: `{ clientId: env.APPLE_SERVICE_ID, clientSecret: options.appleClientSecret ?? "", appBundleIdentifier: APPLE_BUNDLE_ID }`. Keep Google as it is; build the object from both conditions.
  - `trustedOrigins` adds `https://appleid.apple.com` only when `appleReady(env)`.
  - `account: { encryptOAuthTokens: true, accountLinking: { enabled: true } }` (see Rulings).
  - In `databaseHooks.user.create.before`, before the e-mail sign-up branch: if `user.name` trimmed is empty, return `{ data: { ...user, name: "ユーザー" } }` — merge with the existing return path so the sign-up cap still runs for `/sign-up/email`.
  - `/api/auth/*` route: when `appleReady(c.env)`, `await appleClientSecret(c.env, c.env.APPLE_SERVICE_ID)` and pass it as `appleClientSecret`. Other `createAuth` callers stay unchanged (they never exchange Apple codes).
  - `/api/config`: `appleReady: appleReady(c.env)`.
- [ ] **Step 4: Run** the test, then `bunx vitest run tests/auth-confirmation.test.ts tests/auth-flow.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): offer Sign in with Apple when its secrets are set`

### Task 3: Native authorization-code endpoint

**Files:**
- Modify: `packages/auth/src/apple.ts` (store function), `apps/server/src/index.ts` (route, placed before the `/api/auth/*` wildcard like `/api/auth/confirmation/:action`)
- Test: `tests/apple-sign-in.test.ts`

**Interfaces:**
- Consumes: Task 1 `exchangeAppleCode`; Task 2's Apple account rows.
- Produces:
  - `POST /api/auth/apple/native-token`, JSON body `{ authorizationCode: string }` (1–2048 chars, `.strict()`), session required. Replies: 204 stored; 400 bad body; 401 no session; 404 Apple not configured; 409 no Apple account of this user matches the code's `sub`; 502 Apple refused (logs `{"event":"apple_token_exchange_failed"}`).
  - `export function storeNativeAppleToken(env: AuthConfig & Required<AppleConfig>, userId: string, code: string): Promise<"stored" | "mismatch">`

- [ ] **Step 1: Write the failing tests** (Apple's `/auth/token` intercepted in Miniflare):
  - After an Apple sign-in, posting a code stores `account.refresh_token` as `symmetricEncrypt` output (hex, decrypts with `BETTER_AUTH_SECRET` to Apple's refresh token) and replaces `account.id_token` with the exchanged one. The session may still be unconfirmed.
  - **Review Focus 4:** a code whose exchanged `id_token` has a different `sub` returns 409 and leaves `refresh_token` NULL.
  - No session → 401; Apple replies 400 → 502 and the log line, nothing stored; Apple not configured → 404.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.** One `UPDATE account SET refresh_token=?, id_token=?, updated_at=? WHERE user_id=? AND provider_id='apple' AND account_id=?`; zero changes → `"mismatch"`. Encrypt with `symmetricEncrypt` from `better-auth/crypto` (the same scheme `plainToken` in `packages/api/src/account.ts` decrypts). The code is single-use and tied to the person's own Apple `sub`, so no extra CSRF token is needed; say so in a one-line comment.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): store a refresh token for native Apple sign-ins`

### Task 4: Revoke Apple tokens on account deletion

**Files:**
- Modify: `packages/api/src/account.ts`
- Test: `tests/account-deletion.test.ts`

**Interfaces:**
- Consumes: Task 1 `appleReady`, `revokeAppleToken`, `appleTokenAudience`, `APPLE_BUNDLE_ID`.

- [ ] **Step 1: Write the failing tests** next to the Google revoke tests, intercepting `https://appleid.apple.com/auth/revoke`:
  - A user with an Apple account whose `id_token` `aud` is `dev.crelo.kotoseto` is revoked once with `client_id=dev.crelo.kotoseto`, the decrypted refresh token and `token_type_hint=refresh_token`; one with the Services ID audience uses the Services ID.
  - An account with only an access token uses `token_type_hint=access_token`.
  - Apple replies 400: deletion still succeeds and logs `{"event":"token_revoke_failed","provider":"apple"}`.
  - The deletion batch fails: no Apple revoke (same as the Google test "does not revoke Google access when the batch fails").
  - **Review Focus 5:** Apple secrets unset but an Apple account row exists: deletion succeeds, no request is sent, and `{"event":"token_revoke_skipped","provider":"apple"}` is logged.
- [ ] **Step 2: Run** `bunx vitest run tests/account-deletion.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `appleTokens(ctx)` read before the batch (`SELECT refresh_token, access_token, id_token FROM account WHERE user_id=? AND provider_id='apple'`) and revoke after it succeeds, in the same place and the same 5 s window as `revokeGoogle`, Google and Apple in parallel.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(account): revoke Apple tokens when an account is deleted`

### Task 5: Shared flow and the Web login screen

**Files:**
- Modify: `packages/shared/src/auth-flow.ts` (`AuthTransport.apple?`, `AuthFlow.apple`), `apps/web/src/components/AuthPanel.tsx`, `apps/web/src/App.tsx` (config type and prop), the Web stylesheet that defines `.google-button`
- Test: `tests/auth-flow.test.ts`, `tests/login-screen.test.ts` (or the Web AuthPanel test that covers the Google button)

**Interfaces:**
- Produces: `AuthTransport.apple?: () => Promise<void>`; `AuthFlow.apple = () => this.run(...)` with the same steps as `google` (`begin`, transport call, `check`); calling it on a transport without `apple` does nothing.

- [ ] **Step 1: Write the failing tests:**
  - `AuthFlow.apple` calls `begin`, then `transport.apple`, then the confirmation check, exactly like `google`.
  - Web: with `appleReady` the panel shows `Appleでサインイン` and the note text; without it neither appears. Pressing it posts `/sign-in/social` with `provider: "apple"` and the same `callbackURL`/`errorCallbackURL` as Google, and only follows a URL whose protocol is `https:` and hostname is `appleid.apple.com` (anything else shows `認証先を確認できませんでした。`).
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.** Black button with white text and an inline SVG Apple logo (not a text glyph), same size as the Google button, placed above it. The note goes under the buttons in the existing small-text style.
- [ ] **Step 4: Run** the tests and `bunx playwright test e2e/legal-pages.spec.ts e2e/pastel-ui.spec.ts e2e/workspace.spec.ts` (the specs that touch the login screen) (local servers; the Apple button stays hidden there) — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): add the Sign in with Apple button`

### Task 6: Native login (iOS sheet, Android browser)

**Files:**
- Modify: `apps/native/package.json` (`bunx expo install expo-apple-authentication` from `apps/native`), `apps/native/app.json` (`ios.usesAppleSignIn: true`, plugin `"expo-apple-authentication"`), `apps/native/src/components/AuthPanel.tsx`
- Test: `tests/native-auth-panel.test.ts`

**Interfaces:**
- Consumes: Task 2 `appleReady` in config; Task 3 endpoint; Task 5 `AuthFlow.apple`.

- [ ] **Step 1: Write the failing tests** (mock `expo-apple-authentication` and `expo-crypto` the way the file mocks other modules):
  - iOS, `appleReady: true`, `isAvailableAsync` true: an `AppleAuthenticationButton` with `buttonType` SIGN_IN is rendered; `buttonStyle` is BLACK in light theme and WHITE in dark. `appleReady: false` or unavailable: no button and no note.
  - Pressing it calls `signInAsync` with scopes FULL_NAME and EMAIL and `nonce` = SHA-256 hex (`expo-crypto` `digestStringAsync`) of a fresh random raw nonce; then `authClient.signIn.social({ provider: "apple", idToken: { token: identityToken, nonce: raw, user: { name: { firstName, lastName } } } })`; then `authClient.$fetch("/apple/native-token", { method: "POST", body: { authorizationCode } })`. A failed `$fetch` does not stop the login.
  - **Review Focus 3:** `signInAsync` rejecting with code `ERR_REQUEST_CANCELED` leaves no error message and the buttons enabled.
  - Android, `appleReady: true`: a `Appleでサインイン` button styled like the Google one calls `authClient.signIn.social({ provider: "apple", callbackURL: "/", errorCallbackURL: \`${API_ORIGIN}/\` })`. `appleReady: false`: the Android screen renders exactly as before (snapshot of the existing markup).
  - The note text appears under the Apple button on both platforms.
- [ ] **Step 2: Run** `bunx vitest run tests/native-auth-panel.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Check `isAvailableAsync()` once on mount. Missing `identityToken` is an error (`Apple でのログインに失敗しました。もう一度お試しください。`).
- [ ] **Step 4: Run** the test, `bun run --cwd apps/native check-types`, and an iOS simulator build per `docs/MOBILE.md` to confirm the app still builds with the new module. Real Apple sign-in is not expected to work in an unsigned simulator build; record that in the PR.
- [ ] **Step 5: Commit** `feat(native): add Sign in with Apple to the login screen`

### Task 7: Policy and docs

**Files:**
- Modify: `apps/web/src/components/LegalPages.tsx`, `docs/DEPLOYMENT.md`, `docs/OPERATIONS.md`, `docs/STATUS.md`
- Test: `e2e/legal-pages.spec.ts` (update any exact-text assertions)

- [ ] **Step 1: Privacy policy:** add what Apple sends (Apple ID の識別子、メールアドレス（非公開にした場合は Apple の中継用アドレス）、初回だけ名前), add "Sign in with Apple" to Apple Inc.'s line in the processors list, and say the deletion section revokes Apple's tokens the same way as Google's. Update the revision date the page shows.
- [ ] **Step 2: Docs:** DEPLOYMENT — the four secrets, how to register them (`bunx wrangler secret put APPLE_PRIVATE_KEY < key.p8` and the other three), and that the button appears as soon as all four exist. OPERATIONS — Apple revoke next to the Google revoke paragraph, the `apple_token_exchange_failed` / `token_revoke_skipped` log events, and the Email Communication setting for `AUTH_MAIL_FROM`. STATUS — a new top section stating what was verified locally and what is not yet verified (real iOS device, Web/Android against real Apple, relay email delivery).
- [ ] **Step 3: Run** `bunx playwright test e2e/legal-pages.spec.ts` then `bun run ci:build` — Expected: PASS.
- [ ] **Step 4: Commit** `docs: describe Sign in with Apple in the policy and runbooks`

## After merge (owner, with Claude guiding)

1. Register the four secrets with `wrangler secret put` in the owner's terminal.
2. Check Web and Android sign-in against real Apple with the owner's own Apple ID.
3. iOS is checked in the distribution work (signed build / TestFlight).
