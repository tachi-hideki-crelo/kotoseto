# In-app Contact (Google Forms) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a "お問い合わせ" entry on web and native (settings + login screens) that opens a Google Form with the environment pre-filled, plus a public `/support` page and a privacy-policy note.

**Architecture:** No server changes. One shared module builds the form URL; web and native only add links that open it. `/support` is a new public page built like `/privacy`.

**Tech Stack:** TypeScript, React (web, TanStack Router), Expo / React Native (native), Vitest, Playwright, Biome.

**Spec:** `docs/superpowers/specs/2026-12-04-in-app-contact-design.md`

## Global Constraints

- All user-facing copy is Japanese; link/row label is exactly `お問い合わせ`.
- Fallback address is exactly `info@crelo.dev`.
- The environment value never contains personal data (no email, name, user id). Native: `iOS <ver> / アプリ <ver>` or `Android <release> (API <level>) / アプリ <ver>`. Web: `Web / <navigator.userAgent>`. Truncate to 200 code points (not UTF-16 units) before encoding. Android adds the OS release: `Android 15 (API 35) / アプリ <ver>`.
- Each entry point is a one-line addition (another session edits the same settings screens).
- Native opens the form with `Linking.openURL` (same as the terms/privacy links). Web opens it in a new tab with `target="_blank" rel="noreferrer"`.
- Until the owner sends the pre-filled link, the form id and entry id are placeholders; the PR description must say so and they must be replaced before merge.

## Review Focus

- Environment strings with `&`, `#`, `/`, spaces or Japanese text: the value must arrive intact in the form (covered by the encode test in Task 1).
- A very long user agent: truncated to 200 chars, never breaking the URL (Task 1).
- Native app version not yet loaded or failing: the link must still open, with `アプリ 不明` (Task 3).
- Signed-out user on native: settings route shows only "ログインし直してください" — the contact row under 「アプリについて」 must still render (Task 3 test renders with `data` undefined).
- `/support` opened directly (deep link, logged out) and via hash-less reload: must render without sign-in (Task 2 E2E uses the logged-out cookie).

---

### Task 1: Shared contact form URL builder

**Files:**
- Create: `packages/shared/src/contact.ts`
- Modify: `packages/shared/src/index.ts` (add `export * from "./contact";`)
- Test: `tests/contact-form.test.ts`

**Interfaces:**
- Produces:
  - `CONTACT_EMAIL: "info@crelo.dev"`
  - `CONTACT_FORM: { readonly formId: string; readonly environmentEntry: string }` (placeholder values `"PLACEHOLDER_FORM_ID"` and `"entry.0"` until the owner's link arrives)
  - `CONTACT_ENVIRONMENT_MAX = 200`
  - `contactFormUrl(environment: string): string` → `https://docs.google.com/forms/d/e/${formId}/viewform?usp=pp_url&${environmentEntry}=${encodeURIComponent(environment.slice(0, 200))}`

- [ ] **Step 1: Write the failing tests** in `tests/contact-form.test.ts`:
  - `contactFormUrl("iOS 18.2 / アプリ 0.1.52")` starts with `https://docs.google.com/forms/d/e/${CONTACT_FORM.formId}/viewform?usp=pp_url&`, and `new URL(url).searchParams.get(CONTACT_FORM.environmentEntry)` equals `"iOS 18.2 / アプリ 0.1.52"`.
  - Value `"a&b#c=d"` round-trips through `searchParams.get` unchanged and the URL has no raw `#`.
  - Value `"x".repeat(500)` → `searchParams.get(...)` has length 200.
  - `CONTACT_EMAIL === "info@crelo.dev"`.
- [ ] **Step 2:** `bunx vitest run tests/contact-form.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement `packages/shared/src/contact.ts` and the re-export.
- [ ] **Step 4:** `bunx vitest run tests/contact-form.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(shared): add contact form URL builder`.

### Task 2: Web — support page, settings and login links, privacy policy

**Files:**
- Modify: `apps/web/src/components/LegalPages.tsx` (add `export function SupportPage()`; add `<a href="/support">サポート</a>` to the `規約とポリシー` nav; privacy policy: new paragraph in section 6 (外部のサービスへの委託) for Google フォーム, and the 改定 date → `2026年12月5日改定`)
- Modify: `apps/web/src/main.tsx` (route `/support` → `SupportPage`)
- Create: `apps/web/src/lib/contact.ts` — `webContactUrl(): string` = `contactFormUrl("Web / " + navigator.userAgent)`
- Modify: `apps/web/src/components/SettingsDialog.tsx` (one `<a>` in the `legal-links` paragraph)
- Modify: `apps/web/src/components/AuthPanel.tsx` (one `<a>` after the consent `<small>`, or inside it after the privacy link)
- Test: `e2e/contact.spec.ts`

**Interfaces:**
- Consumes: `contactFormUrl`, `CONTACT_EMAIL` from `@taskroom/shared`.

`SupportPage` content (title `サポート`, uses `LegalPage`):
- h2 `お問い合わせ`: text explaining 不具合の報告・ご要望・その他 are accepted via the form; link text `お問い合わせフォームを開く` → `webContactUrl()` (new tab); reply is by email.
- h2 `フォームが使えない場合`: `mailto:info@crelo.dev` link.
- h2 `関連するページ`: links to `/terms`, `/privacy`, `/account-deletion`.

Privacy-policy paragraph (section 6): Google フォーム（Google LLC）でお問い合わせを受け付けること、送られる内容（種類、内容、返信先のメールアドレス、利用環境）、回答は運営者の Google アカウントに保存されること。Also add 「お問い合わせに答えるため」 already exists in 3 — leave it.

- [ ] **Step 1: Write failing E2E** `e2e/contact.spec.ts` (logged-out cookie as in `legal-pages.spec.ts` for the public tests):
  - `/support` shows h1 `サポート`, title `サポート — コトセト`, link `お問い合わせフォームを開く` whose `href` starts with `https://docs.google.com/forms/d/e/` and contains `Web%20%2F%20`, and link `info@crelo.dev` with `href` `mailto:info@crelo.dev`.
  - The logged-out login screen (`/`) shows link `お問い合わせ` with a `docs.google.com/forms` href and `target="_blank"`.
  - Signed in (no logged-out cookie; use `settings-helper.ts` to open settings): settings shows link `お問い合わせ` with a `docs.google.com/forms` href.
  - `/privacy` contains text `Google フォーム`.
- [ ] **Step 2:** `bun run build && bunx playwright test e2e/contact.spec.ts` → FAIL.
- [ ] **Step 3:** Implement the files above.
- [ ] **Step 4:** `bun run build && bunx playwright test e2e/contact.spec.ts e2e/legal-pages.spec.ts e2e/settings-profile-navigation.spec.ts` → PASS.
- [ ] **Step 5:** Commit `feat(web): add support page and contact links`.

### Task 3: Native — settings row and login link

**Files:**
- Create: `apps/native/src/lib/contact.ts` — `contactEnvironment(os: string, osVersion: string | number, appVersion: string | null): string` and `openContactForm(): Promise<void>`
- Modify: `apps/native/src/app/settings.tsx` (one `SettingsRow` right under the `アプリについて` heading, before the version text; `icon` an existing name such as `"summary"`; title `お問い合わせ`; description `不具合の報告やご要望をフォームで送ります`)
- Modify: `apps/native/src/components/AuthPanel.tsx` (one pressable text `お問い合わせ` next to the terms/privacy links, calling `openContactForm()`)
- Test: `tests/native-contact.test.ts`

**Interfaces:**
- Consumes: `contactFormUrl` from `@taskroom/shared`; `installedAppVersion()` from `apps/native/src/lib/app-updates.ts` (returns `{ version, versionCode }`).
- `contactEnvironment("ios", "18.2", "0.1.52")` → `"iOS 18.2 / アプリ 0.1.52"`; `("android", "15 (API 35)", "0.1.52")` → `"Android 15 (API 35) / アプリ 0.1.52"` (the OS version comes from `Platform.constants.Release` plus `Platform.Version`); `appVersion` null → `"… / アプリ 不明"`.
- `openContactForm()`: reads `Platform.OS`/`Platform.Version`, awaits `installedAppVersion()` (catching errors → null), then `Linking.openURL(contactFormUrl(contactEnvironment(...)))`, swallowing open errors like `openLegal`.

- [ ] **Step 1: Write failing tests** in `tests/native-contact.test.ts` (mock `react-native` `Platform`/`Linking` and `../apps/native/src/lib/app-updates` with `vi.mock`, as the other `native-*` tests do):
  - the three `contactEnvironment` cases above;
  - `openContactForm()` with iOS 18.2 and version `0.1.52` calls `openURL` once with a URL whose environment param is `iOS 18.2 / アプリ 0.1.52`;
  - `installedAppVersion` rejecting → param ends with `/ アプリ 不明`, `openURL` still called;
  - source check: `settings.tsx` contains `title="お問い合わせ"` after the `アプリについて` heading, and `AuthPanel.tsx` calls `openContactForm` (read the files with `node:fs`, the pattern used in other native tests).
- [ ] **Step 2:** `bunx vitest run tests/native-contact.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `bunx vitest run tests/native-contact.test.ts tests/native-auth-panel.test.ts` → PASS; `bun run check-types` → no errors.
- [ ] **Step 5:** Commit `feat(native): add contact entry to settings and login`.

### Task 4: Whole-branch verification

- [ ] `bun run lint` → no errors.
- [ ] `bun run check-types` → no errors.
- [ ] `bun run --cwd apps/web build && bun run test` → all pass.
- [ ] `bun run test:e2e` for `e2e/contact.spec.ts`, `e2e/legal-pages.spec.ts`, `e2e/settings-profile-navigation.spec.ts` → pass; record results for the PR.
- [ ] iOS simulator: settings row and login link open the form URL in the browser (record in the PR; if the simulator build is not possible here, say so).
