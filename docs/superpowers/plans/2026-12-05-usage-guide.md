# Usage Guide Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show first-time users a 4-card welcome guide once per account and platform (web / mobile), add a public `/help` page, two settings rows to reach them, and a native no-projects empty state.

**Architecture:** A new D1 table `user_guides` records who has seen which guide on which platform; the migration backfills every existing user as seen. `snapshot()` returns `guides.welcome` for the requested platform and a new `guide.dismiss` RPC records it. Card copy lives in `packages/shared/src/guide.ts`; web renders it in a `Modal`, native in a `/welcome` stack screen. `/help` is a static SPA route styled like the legal pages.

**Tech Stack:** Cloudflare Workers + D1, Drizzle (schema + drizzle-kit generated migration mirror), oRPC, zod, React (Vite, TanStack Router/Query, lucide-react), Expo Router, Vitest (Miniflare), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-05-usage-guide-design.md`

## Global Constraints

- Guide name: `"welcome"` only. Platforms: `"web" | "mobile"` (reuse `layoutPlatformSchema`).
- Migration file: `packages/db/migrations/0028_user_guides.sql`; drizzle mirror under `packages/db/src/migrations/<timestamp>_user_guides/` via `bun run --cwd packages/db db:generate`.
- Missing `guides` in a snapshot (old server / old cache) means "do not show".
- Never show the guide while offline / read-only (`editable === false` on native, `workspace.online === false` or cache fallback on web).
- Do not touch: web `SettingsDialog` `legal-links` paragraph, native settings 「アプリについて」 block, `LegalPages.tsx` (the in-app-contact branch edits those).
- Settings section heading 「ヘルプ」 with exactly two rows: 「使い方ガイド」 (description 「機能の使い方とよくある質問」) and 「はじめの説明をもう一度見る」 (description 「最初に出る説明を、もう一度表示します」).
- Native settings opens help with `Linking.openURL(\`${API_ORIGIN}/help\`)`, the same way `openLegal` does in `apps/native/src/components/AuthPanel.tsx`.
- All user-facing copy is Japanese; code, comments, commits in English. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Card copy (exact; `packages/shared/src/guide.ts`):
  1. 「コトセトへようこそ」 — 「仕事ごとに、タスクと会話をひとつの場所にまとめられます。」
  2. 「プロジェクト」 — 「仕事やチームごとにプロジェクトを作ります。」 / web: 「左のメニューの「プロジェクト」の＋から作れます。」 mobile: 「ホームの上の「＋ 作成」から作れます。」 / 「メンバーを招待すると、一緒にタスクとチャットを使えます。参加している人だけが見られます。」
  3. 「タスクとビュー」 — 「タスクを追加して、期限・担当者・優先度を決めます。」 / 「一覧・カレンダー・ボード・タイムラインで見られます。ビューの並びは、あなただけのものです。」
  4. 「チャットとメモ」 — 「プロジェクトごとに会話でき、メッセージからタスクを作れます。」 / 「メモは自分だけが見られます。」 / 「使い方は「設定」の「使い方ガイド」で、いつでも確かめられます。」
- Buttons: 「スキップ」, 「戻る」, 「次へ」, last card 「プロジェクトを作成」 + 「あとで」 (no projects) or 「はじめる」 (has projects). Progress text 「{n} / 4」. Dialog/screen accessible title 「はじめての方へ」.

## Review Focus

1. Existing accounts after deploy must never see the guide automatically — covered by the migration backfill test (Task 1) and seed-guides for every demo user (Task 1/5).
2. Snapshot must not fail if `user_guides` is missing (migration applied late) — Task 1 test drops the table and expects a snapshot without `guides`.
3. A failed `guide.dismiss` must not block or error the UI — Task 2/4 close the guide before the request and swallow its error (web unit test with a rejecting api).
4. Opening a deep link (`?task=`, `#invite=`, reset password…) must not stack the guide over it — Task 2 `shouldOpenWelcome` test.
5. The last button must reflect projects at press time (a user invited mid-guide) — Task 2 and Task 4 read `projects.length` when rendering the last card, not when opening.

---

### Task 1: Server — `user_guides` table, snapshot flag, `guide.dismiss`

**Files:**
- Modify: `packages/db/src/schema/app.ts` (add `userGuides` table after `taskDrafts`)
- Create: `packages/db/migrations/0028_user_guides.sql`, drizzle mirror `packages/db/src/migrations/<ts>_user_guides/{migration.sql,snapshot.json}`
- Modify: `packages/shared/src/index.ts` (`Snapshot.guides?: { welcome: boolean }`; export `guideNameSchema = z.literal("welcome")`)
- Modify: `packages/api/src/services.ts` (`snapshot()`), `packages/api/src/routers/index.ts` (`guide.dismiss`), `packages/api/src/account.ts` (`PERSONAL_TABLES` += `"user_guides"`)
- Create: `packages/api/src/guides.ts`
- Create: `scripts/seed-guides.sql`; Modify: `scripts/e2e-server.ts` (run it after `seed-hosts.sql`), `apps/server/package.json` `db:seed:local` (append it)
- Test: `tests/user-guides-migration.test.ts`, `tests/user-guides.test.ts`

**Interfaces:**
- Produces: table `user_guides(user_id, platform, guide, seen_at)`, PK `(user_id, platform, guide)`, `platform` CHECK `IN ('web','mobile')`, FK `user_id → user.id ON DELETE CASCADE`.
- Produces: `readGuides(ctx: Context, platform: "web" | "mobile"): Promise<{ welcome: boolean } | undefined>` (undefined when the table is missing) and `dismissGuide(ctx: Context, input: { guide: "welcome"; platform: "web" | "mobile" }): Promise<{ ok: true }>` in `packages/api/src/guides.ts`.
- Produces: RPC `api.guide.dismiss({ guide: "welcome", platform })` → `{ ok: true }`.
- Produces: `Snapshot.guides?: { welcome: boolean }`, set on the base object before the no-projects early return.
- Produces: seed users `demo-first` (「はじめての利用者」, `first@example.test`, no projects) and `demo-invitee` (「招待された利用者」, `invitee@example.test`, member of `workspace-main` and sole admin of a new project `project-invitee` 「招待テスト」 hosted in `seed-hosts.sql`; do not add them to existing projects, other specs count those members) in `scripts/seed.sql` and in `DEV_USER_IDS` (`apps/server/src/security.ts`); `scripts/seed-guides.sql` inserts seen rows (both platforms) for every demo user except these two.

- [ ] **Step 1: Write the failing migration test** `tests/user-guides-migration.test.ts`, modeled on `tests/task-drafts-migration.test.ts` and `tests/login-confirmed-migration.test.ts`:
  - `"creates the same user_guides table in both migration paths"`: apply migrations `< "0028"` + `scripts/seed.sql`, then CLI vs drizzle path; `sqlite_master` rows for `tbl_name='user_guides'` are equal.
  - `"marks every existing user as having seen welcome on both platforms"`: after seed + 0028, `SELECT COUNT(*) FROM user_guides WHERE guide='welcome'` equals `2 * (SELECT COUNT(*) FROM user)`; a user inserted afterwards has 0 rows.
- [ ] **Step 2: Run it** — `bunx vitest run tests/user-guides-migration.test.ts` → FAIL (no 0028 file).
- [ ] **Step 3: Add the Drizzle table, run `bun run --cwd packages/db db:generate`, write `0028_user_guides.sql`** = the generated DDL plus a commented backfill:
  ```sql
  INSERT OR IGNORE INTO `user_guides`(`user_id`,`platform`,`guide`,`seen_at`)
  SELECT `id`,p.value,'welcome',strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM `user`, json_each('["web","mobile"]') p;
  ```
- [ ] **Step 4: Run it** → PASS. Also run `bunx vitest run tests/account-deletion-schema.test.ts` → FAIL until `PERSONAL_TABLES` has `"user_guides"`; add it → PASS.
- [ ] **Step 5: Write the failing API test** `tests/user-guides.test.ts` (harness copied from `tests/blocks.test.ts`: built server in Miniflare, migrations + `seed.sql`, `client(user)`):
  - `"returns welcome=false for a user with no row, per platform"`: `client("demo-first").snapshot({platform:"mobile"})` → `guides` toEqual `{welcome:false}`; same for web (no platform).
  - `"returns welcome=true for seeded users"`: insert rows via `seed-guides.sql`, `client("demo-owner").snapshot()` → `{welcome:true}`.
  - `"dismiss records only the given platform and is idempotent"`: `guide.dismiss({guide:"welcome",platform:"web"})` twice → both `{ok:true}`; web snapshot `{welcome:true}`, mobile `{welcome:false}`.
  - `"rejects unknown guide names"`: `guide.dismiss({guide:"tour"})` rejects.
  - `"omits guides when the table is missing"`: `DROP TABLE user_guides` on a fresh Miniflare instance, snapshot resolves and `guides` is `undefined`.
  - `"account deletion removes guide rows"`: delete `demo-leaver` via the existing account-deletion RPC (see `tests/account-deletion.test.ts` for the input), then `SELECT COUNT(*) FROM user_guides WHERE user_id='demo-leaver'` = 0.
- [ ] **Step 6: Run** — `bun run test` would take 3 min; first `bun run --cwd apps/server build` then `bunx vitest run tests/user-guides.test.ts` → FAIL.
- [ ] **Step 7: Implement** `guides.ts` (`readGuides` catches only errors whose message includes `no such table: user_guides` and returns `undefined`; `dismissGuide` does `INSERT OR IGNORE` with `new Date().toISOString()`), wire `snapshot()` (call `readGuides(ctx, platform)` in the first `Promise.all`, put `guides` on `base` only when defined) and the `guide.dismiss` route (`p.input(z.object({ guide: guideNameSchema, platform: layoutPlatformSchema }))`, `runService("guide.dismiss", …)`). Add `demo-first` to `seed.sql` / `DEV_USER_IDS`; write `seed-guides.sql`; hook it into `e2e-server.ts` and `db:seed:local`.
- [ ] **Step 8: Run** `bun run --cwd apps/server build && bunx vitest run tests/user-guides.test.ts tests/user-guides-migration.test.ts tests/account-deletion-schema.test.ts` → PASS; `bun run check-types` → no errors.
- [ ] **Step 9: Commit** `feat(api): record seen guides per platform`

### Task 2: Web — welcome guide dialog and settings rows

**Files:**
- Create: `packages/shared/src/guide.ts` (export from the package index the same way other modules are exported, e.g. `./profile`)
- Create: `apps/web/src/components/WelcomeGuide.tsx`, `apps/web/src/lib/welcome-guide.ts`
- Modify: `apps/web/src/App.tsx` (state + render + `?guide=welcome`), `apps/web/src/components/SettingsDialog.tsx` (new section between 「表示とタスク」 and 「外部サービスとの連携」; new props `onWelcomeGuide: () => void`)
- Modify: `apps/web/src/index.css` (dialog styles, reuse modal tokens)
- Test: `tests/welcome-guide.test.ts`

**Interfaces:**
- Produces (`packages/shared/src/guide.ts`): `type GuidePlatform = "web" | "mobile"`; `interface WelcomeCard { id: "welcome" | "projects" | "tasks" | "chat"; title: string; body: string[] }`; `welcomeCards(platform: GuidePlatform): WelcomeCard[]` (copy from Global Constraints).
- Produces (`apps/web/src/lib/welcome-guide.ts`): `shouldOpenWelcome(input: { snapshot: Snapshot | null; online: boolean; fromCache: boolean; href: string }): boolean` — true only when `snapshot?.guides?.welcome === false`, online, not from cache, and the initial URL has none of `#invite=`, path `/reset-password`, or search params `task|project|settings|message|tab`. `?guide=welcome` is handled separately (always opens, records nothing new).
- Produces: `<WelcomeGuide platform="web" hasProjects={boolean} onClose={(reason: "skip" | "done" | "create") => void} />`.

- [ ] **Step 1: Write failing tests** in `tests/welcome-guide.test.ts`:
  - `welcomeCards("web")` has 4 cards with titles `["コトセトへようこそ","プロジェクト","タスクとビュー","チャットとメモ"]`; card 2 body contains 「左のメニューの「プロジェクト」の＋から作れます。」 for web and 「ホームの上の「＋ 作成」から作れます。」 for mobile.
  - `shouldOpenWelcome`: true for `{guides:{welcome:false}}`, online, `href:"http://x/"`; false for `welcome:true`, for missing `guides`, offline, `fromCache`, and for each of `/?task=1`, `/?project=p`, `/?settings=google-calendar`, `/?message=m&project=p`, `/?tab=chat`, `/#invite=t`, `/reset-password?token=t`.
  - SSR render (`renderToStaticMarkup`) of `<WelcomeGuide hasProjects={false} …>` on the last card shows 「プロジェクトを作成」 and 「あとで」; with `hasProjects` shows 「はじめる」. Expose an `initialIndex` prop for the test (default 0).
- [ ] **Step 2: Run** `bunx vitest run tests/welcome-guide.test.ts` → FAIL.
- [ ] **Step 3: Implement** `guide.ts`, `welcome-guide.ts`, `WelcomeGuide.tsx` (uses `Modal` without `closeOnBackdrop`; Esc → `onClose("skip")`; lucide icons `Sparkles`, `FolderPlus`, `LayoutGrid`, `MessagesSquare`; progress 「{n} / 4」; accessible title 「はじめての方へ」).
- [ ] **Step 4: Wire App.tsx**: `const [welcomeOpen, setWelcomeOpen] = useState(false)`; a one-shot effect (ref guard) evaluates `shouldOpenWelcome` with the *initial* `location.href` captured at mount, when the first live snapshot arrives; `?guide=welcome` opens it (then `history.replaceState` drops the param). `onClose(reason)`: `setWelcomeOpen(false)`; if `snapshot.guides?.welcome === false` → `queryClient.setQueryData(["workspace"], d => d && { ...d, guides: { welcome: true } })` and `void api.guide.dismiss({ guide: "welcome", platform: "web" }).catch(() => {})`; if `reason === "create"` → `setProjectDialog("new")`. `hasProjects` = `snapshot.projects.length > 0` at render time. SettingsDialog `onWelcomeGuide` → close settings, `setWelcomeOpen(true)`. The 「使い方ガイド」 row is an `<a href="/help" target="_blank" rel="noreferrer">` styled as a `SettingsRow` (add an `href` option to `SettingsRow` if it only takes `onClick`).
- [ ] **Step 5: Run** `bunx vitest run tests/welcome-guide.test.ts` → PASS; `bun run lint && bun run check-types` → clean.
- [ ] **Step 6: Commit** `feat(web): show the welcome guide once and from settings`

### Task 3: Web — public `/help` page

**Files:**
- Create: `apps/web/src/components/HelpPage.tsx` (own markup using the existing `legal-page` / `legal-document` / `legal-back` CSS classes; do not edit `LegalPages.tsx`)
- Modify: `apps/web/src/main.tsx` (route `/help`), `apps/web/public/sitemap.xml` (`https://kotoseto.com/help`), `apps/web/src/index.css` (only if a table-of-contents style is needed)
- Test: `tests/help-page.test.ts`

**Interfaces:**
- Produces: `export function HelpPage(): JSX.Element`; section ids `start`, `projects`, `tasks`, `chat`, `notifications`, `faq`, `support` (spec §4 items 1–7, in that order); `<h1>` 「コトセトの使い方」; a TOC `nav` with `aria-label="目次"`; final links 「お問い合わせ」 → `/support` and 「はじめの説明をもう一度見る」 → `/?guide=welcome`; FAQ entries as `<details><summary>`; the account-deletion FAQ links to `/account-deletion`.

- [ ] **Step 1: Write failing test** `tests/help-page.test.ts`: SSR render of `HelpPage` contains 「コトセトの使い方」, all seven `id="…"` anchors, eight `<summary>` FAQ items, `href="/support"`, `href="/?guide=welcome"`, `href="/account-deletion"`; `sitemap.xml` contains `https://kotoseto.com/help`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Write the page.** Every button/menu name quoted in the copy must exist in the UI (grep `apps/web/src` / `apps/native/src` for each quoted label). Widget steps mirror `apps/native/src/lib/widget-guide.ts`. Retention facts: chat attachments 7 days after posting, task attachments 7 days after completion; invitation links 7 days, single use; storage counted per project host.
- [ ] **Step 4: Run** → PASS; lint + types clean.
- [ ] **Step 5: Commit** `feat(web): add the public help page`

### Task 4: Native — welcome screen, settings rows, no-projects empty state

**Files:**
- Create: `apps/native/src/app/welcome.tsx`, `apps/native/src/lib/welcome-guide.ts`
- Modify: `apps/native/src/app/index.tsx` (open `/welcome` once; no-projects empty state in `page` mode), `apps/native/src/app/settings.tsx` (「ヘルプ」 section between 「通知」 and 「外部サービスとの連携」), `apps/native/src/components/MenuIcon.tsx` (`"help"`)
- Test: `tests/native-welcome-guide.test.ts`; extend `tests/native-settings-navigation.test.ts`

**Interfaces:**
- Consumes: `welcomeCards("mobile")` (Task 2), `api.guide.dismiss` (Task 1).
- Produces (`lib/welcome-guide.ts`): `shouldShowWelcome(input: { snapshot: Snapshot | null; editable: boolean; dismissed: boolean }): boolean` (true only for `guides?.welcome === false && editable && !dismissed`); `markWelcomeDismissed(userId: string): void` / `welcomeDismissed(userId: string): boolean` (module-level `Set`, survives screen remounts for the app session).
- Produces: route `/welcome` with optional param `replay=1`.

- [ ] **Step 1: Write failing tests**: `shouldShowWelcome` truth table (false when `guides` missing, `welcome:true`, `editable:false`, or dismissed); SSR render of the welcome screen at the last card shows 「プロジェクトを作成」/「あとで」 without projects and 「はじめる」 with projects (mock `expo-router`, `react-native`, `useWorkspace` like `tests/native-settings-navigation.test.ts`); settings test: rows 「使い方ガイド」 and 「はじめの説明をもう一度見る」 exist, pressing the first calls `Linking.openURL` with `…/help`, the second calls `router.push("/welcome?replay=1")` (or the object form); home render with `projects: []` and `editable: true` shows 「最初のプロジェクトをつくりましょう」 and a 「プロジェクトを作成」 button that navigates to `/project/new`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Home: effect pushes `/welcome` when `shouldShowWelcome({ snapshot, editable, dismissed: welcomeDismissed(userId) })`. Welcome screen: horizontal paging (`ScrollView pagingEnabled` or index state + swipe), buttons per Global Constraints. Leaving the screen by any path (buttons, Android back, iOS swipe) counts as closing: in an unmount effect, unless `replay`, call `markWelcomeDismissed(userId)`, `void api.guide.dismiss({ guide: "welcome", platform: "mobile" }).catch(() => {})`, then `void refresh()`. 「プロジェクトを作成」 → `router.replace("/project/new")`. Empty state copy: 「最初のプロジェクトをつくりましょう」 / 「自分のタスクから始めて、あとからメンバーを招待できます。」, shown in `page` mode only when online and `snapshot.projects.length === 0`.
- [ ] **Step 4: Run** the two test files → PASS; `bun run check-types`, `bun run lint`, `bun run build:native` → clean.
- [ ] **Step 5: Commit** `feat(native): add the welcome guide, help rows and empty home`

### Task 5: E2E, docs, full verification

**Files:**
- Create: `e2e/welcome-guide.spec.ts`
- Modify: `docs/OPERATIONS.md` (owner steps: apply 0028 before merge; the review-account reset command), `docs/STATUS.md` (new entry at the top)
- Verify: all existing `e2e/*.spec.ts`

- [ ] **Step 1: Write `e2e/welcome-guide.spec.ts`** (login helper as in `e2e/workspace.spec.ts`, cookie `taskroom_dev=demo-first`, wait for 「はじめての方へ」 instead of 「ワークスペース」):
  - shows the guide, 「次へ」 ×3 reaches 「4 / 4」, 「戻る」 goes to 「3 / 4」, last card has 「プロジェクトを作成」; clicking it opens 「新しいプロジェクト」; reload → no 「はじめての方へ」.
  - `demo-invitee` (has a project) sees the guide; the last card shows 「はじめる」; 「スキップ」 on card 1 closes it; reload → no guide.
  - `demo-owner` sees no guide on load; settings 「はじめの説明をもう一度見る」 opens it and 「スキップ」 closes it; 「使い方ガイド」 link has `href="/help"`.
  - `/help` with cookies cleared shows 「コトセトの使い方」 and the 目次 links; `/?guide=welcome` as `demo-owner` opens the guide.
  - mobile viewport (390 wide) renders the dialog without horizontal overflow.
- [ ] **Step 2: Run** `bun run test:e2e` (builds first) → all specs PASS, including every pre-existing spec (they must not see the guide).
- [ ] **Step 3: Docs.** OPERATIONS: before merging, back up and `bun run db:migrate:remote`; after that, to show the guide to the store review account:
  ```bash
  bunx wrangler d1 execute taskroom --remote --config apps/server/wrangler.jsonc --command "DELETE FROM user_guides WHERE guide='welcome' AND user_id=(SELECT id FROM user WHERE email='<REVIEW_ACCOUNT_EMAIL の値>')"
  ```
  (check the D1 database name in `apps/server/wrangler.jsonc` and match the existing remote commands in OPERATIONS). STATUS: what shipped, what was verified, what is unverified (iOS/Android device check).
- [ ] **Step 4: Full suite** `bun run lint && bun run check-types && bun run --cwd apps/web build && bun run test` → all pass.
- [ ] **Step 5: iOS simulator check** (dev build): new account (`demo-first` against local API) sees the guide, can page through and close it, it does not come back; settings rows work; empty home shows. Record results for the PR. Android emulator if available; otherwise note it.
- [ ] **Step 6: Commit** `test(e2e): cover the welcome guide and help page` / `docs: usage guide operations`
