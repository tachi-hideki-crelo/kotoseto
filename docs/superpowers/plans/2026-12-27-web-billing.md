# Web での購入 実装計画（課金の 2/4）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Web でプラスを買え、変更・解約でき、買った状態がすべての端末に反映される。退会すると請求も止まる。

**Architecture:** 購入の正本は RevenueCat（決済は Stripe）。サーバーは Webhook・購入の直後・定期の見直しのどれでも、同じ関数 `syncBilling` で RevenueCat の今の状態を取り直し、`subscriptions` の `revenuecat` の行を上書きする。購入は、ダイアログではない専用のページ `/plus` に RevenueCat の Web SDK を埋め込んで行う。退会のときの解約は、失敗しても必ずやり直せるように、表 `billing_closures` に残してから行う。

**Tech Stack:** Bun、Cloudflare Workers、D1、oRPC、React（Vite）、RevenueCat REST API v2、`@revenuecat/purchases-js` 1.84.2、vitest＋Miniflare、Playwright

**Spec:** `docs/superpowers/specs/2026-12-06-plans-and-billing-design.md`（「進め方」の 2）

## PR の分け方

| PR | 中身 | タスク | マージしたときの変化 |
|---|---|---|---|
| A | 購入の状態をサーバーに反映する | 1〜4 | 無し（鍵を入れるまで動かない） |
| B1 | 購入のページの API | 5 | 無し（同上） |
| B2 | Web の購入のページと、契約の管理への入り口 | 6 | 無し（同上） |
| C | 退会のときの解約 | 7〜8 | 無し（同上） |
| D1 | 販売の準備（手順書、公開の前の検査、手順の SQL のテスト） | 10 の Step 1・2・3c | 無し |
| D2 | 規約・特定商取引法の表記・切り替え | 9 と 10 の残り | **公開ページが変わる。最後の 1 行で販売を始める** |

1 つの PR は差分 300〜1,000 行を目安にし、前の PR をマージしてから次を出す。B は、2 つ合わせると 2,000 行を超えたため、API とページに分けた。D も 1,000 行を超えるため、見た目の変わらない準備（D1）を先に出す。この計画の「PR D」は、公開ページと販売の開始（D2）を指す。A〜D1 は、持ち主のアカウントの準備ができる前に作ってマージできる。D2 の切り替えの前に、テスト環境での購入の確認（タスク 10）を済ませる。

## Global Constraints

- 値段（税込）: 月 ¥480、年 ¥4,800（`PLUS_PRICE`）。お試し 14 日、1 人 1 回。どの売り場でも同じ。
- entitlement は `plus` の 1 つ。RevenueCat の利用者 ID はコトセトの利用者 ID。匿名の購入はさせない。
- 上限の判定は `subscriptions` の表だけを見る。リクエストのたびに RevenueCat へ問い合わせない。`manual` の行は、RevenueCat からの更新で変えない。
- 支払いの失敗の猶予期間（RevenueCat の `gives_access: true`）の間は、プラスのまま。
- 退会済み・知らない利用者 ID では、`subscriptions` に行を作らない。
- 環境変数（`Env`、どれも任意）: `REVENUECAT_PROJECT_ID`、`REVENUECAT_WEB_KEY`（公開の鍵）、`REVENUECAT_ENVIRONMENT`（`"sandbox"` のときだけ sandbox。ほかは production）は `vars`。`REVENUECAT_SECRET_KEY`（v2 の鍵）、`REVENUECAT_WEBHOOK_SECRET` は `wrangler secret`。Secret の値を、コミット・ログ・PR に出さない。
- アプリ（iOS・Android）には、値段・購入の案内・Web で買う方法を出さない。退会の画面の解約の案内だけは出す。
- コトセトから、お試し・更新・解約のメールは送らない。
- ログは固定の `event` 名と原因の分類だけ。利用者 ID、メールアドレス、RevenueCat の応答の本文は残さない。
- 日時は `Date.prototype.toISOString()` の形で書く（SQL が文字として比べるため）。`expires_at` を書くのは `billing.ts` の 1 か所だけ（`scripts/plan.ts` の手動分を除く）。
- 本番のマイグレーションは、毎回、持ち主の許可を得てから、**マージの前に**当てる。

## Review Focus

- Webhook が届かなかったとき（RevenueCat のやり直しは約 80 分で終わる）: 更新した人がフリーに落ちず、やめた人が使い続けない（タスク 1・4）。
- 古い問い合わせの結果が、新しい結果のあとに書かれたとき: 新しいほうが残る（タスク 2）。
- RevenueCat が止まっている、鍵が違う、応答の形が変わったとき: 買った人のプラスを外さない（タスク 2）。
- 退会の直前に始めた購入が、退会のあとで成立したとき: 請求が続かない（タスク 7）。
- 別のタブやスマホで買ったあと、古い画面でもう一度買おうとしたとき: 二重に買えない（タスク 5・6）。

## 設計書から変えたこと・足したこと

| 変えたこと | 理由 |
|---|---|
| 購入は設定のダイアログではなく、専用のページ `/plus` で行う | カードの本人確認（3D セキュア）の画面はページ本体に出る。モーダルのダイアログを開いている間は、その外を操作できない |
| 購入のリンクではなく Web SDK を埋め込む | リンクの購入画面は、言語を指定できない。SDK は `ja` を指定できる |
| 公開の鍵は `/api/config` ではなく、ログインした人だけの `plan.checkout` で返す | 購入のページは、利用者 ID・メール・今のプランも要るため、1 回で済ませる |
| 切り替えを入れる直前に、全プロジェクトを一度「プラスの保存」にする（SQL 1 行） | 何もしないと、最初の夜に、フリーの半年を過ぎた履歴が予告なしに消える。こうすると、今ある 30 日の猶予とお知らせが、そのまま全員に付く |

**お試しの終わりのメール:** RevenueCat は、1 か月以下のお試しには「もうすぐ終わる」のメールを送らない（始まりのメールは送る）。購入のページとプランの画面に、終わる日と、そのあとの値段を必ず出して補う。

## ファイルの分担

| ファイル | 役割 |
|---|---|
| `packages/api/src/revenuecat.ts`（新） | RevenueCat の API を呼ぶだけ。応答の検証とエラーの分類 |
| `packages/api/src/billing.ts`（新） | `subscriptions` への反映、購入のページの情報、管理の URL、退会のあとの解約 |
| `packages/api/src/plan.ts` | プランの判定に、更新の遅れの余裕を足す |
| `apps/server/src/revenuecat-webhook.ts`（新） | Webhook の認証と、対象の利用者の取り出し |
| `apps/web/src/lib/purchases.ts`（新） | SDK を使う唯一の場所（遅れて読み込む） |
| `apps/web/src/components/PlusPage.tsx`（新） | `/plus`。申し込みの内容の確認と購入 |
| `apps/web/src/components/PlanSettings.tsx` | 購入のページと契約の管理への入り口 |

---

## PR A: 購入の状態をサーバーに反映する（`feat/web-billing`）

### Task 1: プランの判定に、更新の遅れの余裕を足す

**Files:**
- Modify: `packages/api/src/plan.ts`、`docs/OPERATIONS.md`
- Test: `tests/plans.test.ts`

**Interfaces:**
- Produces: `export const RENEWAL_SLACK_DAYS = 16`、`givesPlusSql(now?)`（引数と戻りは今のまま）

余裕は `source='revenuecat'` の行だけに付ける。`active=1` のまま `expires_at` を過ぎても 16 日はプラスとする（支払いの猶予 14 日＋ 2 日）。やめた人は Webhook かタスク 4 の見直しで `active=0` になるので、余裕で使い続けることは無い。

- [ ] **Step 1: 失敗するテストを書く**（`describe("planSql")` に足す。`now` は固定）
  - `it.each`「RevenueCat の行は、期限から 16 日までプラス」: 期限が `now` の 16 日前より 1ms 後 → `plus`、ちょうど 16 日前 → `free`、`active=0` で期限が未来 → `free`
  - 「手で付けたプラスは、期限ちょうどで終わる」: `manual`、`expires_at = now` → `free`
- [ ] **Step 2: 失敗を確かめる** — `bunx vitest run tests/plans.test.ts` → 1 つ目が `expected 'free' to be 'plus'`
- [ ] **Step 3: `givesPlusSql` を直す** — `now` が無いときの式も、同じ書式（`%Y-%m-%dT%H:%M:%fZ`）で 16 日引く
- [ ] **Step 4: 通ることを確かめる** — `bunx vitest run tests/plans.test.ts tests/plan-script.test.ts tests/plan-retention.test.ts` → PASS
- [ ] **Step 5: コミット** — `feat(api): keep Plus while a renewal is late`

### Task 2: RevenueCat の状態を取り直して書く

**Files:**
- Create: `packages/api/src/revenuecat.ts`、`packages/api/src/billing.ts`、`tests/helpers/revenuecat.ts`
- Modify: `packages/api/src/context.ts`（`Env` に上の 5 つ）、`packages/api/src/services.ts`（`notify` の中身を、`ctx` の無い所からも呼べる `publish(env, waitUntil, scope)` に分ける。`notify` の動きは変えない）
- Test: `tests/billing.test.ts`

**Interfaces:**
- Produces（`revenuecat.ts`）:

```ts
export type BillingEnv = Pick<Env, "REVENUECAT_PROJECT_ID" | "REVENUECAT_SECRET_KEY" | "REVENUECAT_ENVIRONMENT">;
export type RevenueCatSubscription = {
  id: string;
  store: string; // "rc_billing" | "stripe" | "app_store" | "play_store" | "promotional" | …
  givesAccess: boolean;
  plus: boolean; // entitlements.items に lookup_key === "plus" がある
  status: string;
  autoRenewal: string;
  endsAt: number | null; // ends_at ?? current_period_ends_at（ms）
};
export class RevenueCatError extends Error { reason: "timeout" | "network" | "unauthorized" | "rate_limited" | "unexpected"; }
export function billingReady(env: BillingEnv): boolean; // プロジェクト ID と v2 の鍵がある
/** 利用者がいなければ null。`all` は sandbox と production を 1 回ずつ問い合わせて合わせる（どちらも null なら null）。 */
export function listSubscriptions(env: BillingEnv, userId: string, environment?: "current" | "all"): Promise<RevenueCatSubscription[] | null>;
```

- Produces（`billing.ts`）:

```ts
/** 今の状態を取り直して書く。書いたあとのプラスの有無を返す。失敗したら投げ、行は変えない。 */
export async function syncBilling(env: Env, userId: string, waitUntil: (p: Promise<unknown>) => void): Promise<boolean>;
```

- Produces（`tests/helpers/revenuecat.ts`）: `fakeRevenueCat()` — `globalThis.fetch` を置き換え、`https://api.revenuecat.com/v2/` だけに答える。`set(userId, subscriptions | null)`、`fail(status | "timeout")`、`calls` を持つ。タスク 4・6・7 でも使う。

決めたこと:
- `GET https://api.revenuecat.com/v2/projects/{project}/customers/{encodeURIComponent(userId)}/subscriptions?limit=100&environment=…`、`Authorization: Bearer`、時間切れ 10 秒、転送は追わない。応答は zod で確かめ、知らない項目と知らない `store`・`status` は許す。
- 選ぶのは `givesAccess && plus` のうち、`endsAt` が最も遅いもの（`null` は最も遅い）。
- 書く値: `active` 1／0、`trial = status === "trialing"`、`will_renew = ["will_renew","will_change_product","has_already_renewed"].includes(autoRenewal)`、`store` は `rc_billing` → `'stripe'`、`app_store`・`play_store` はそのまま、ほか（売っていない `stripe` も）は NULL。Web の契約とストアの契約が両方あれば、期限は長いほう、`store` は Web（解約の入り口を出せるのは、こちらだけのため）。
- `updated_at` は**問い合わせを始めた時刻**。`ON CONFLICT … WHERE excluded.updated_at >= subscriptions.updated_at` で、古い結果では上書きしない。
- 有効な契約が無いときは `active` を 0 にする（`expires_at` は残す）。行が無くても `active=0` の行を作る（あとから届いた古い「契約あり」に上書きされないため）。同じミリ秒に始めた問い合わせどうしでは、プラスを残す（間違って残っても見直しで終わるが、間違って外れると戻らないため）。
- 404（`null`）で、手元の行が `active=1` のときは投げる（プロジェクト ID の間違いで全員のプラスを外さないため）。
- `INSERT … SELECT … FROM user WHERE id=? AND deleted_at IS NULL` で、退会済み・知らない ID では作らない。
- `PLAN_LIMITS_ENABLED` が入っていて有効なら、同じバッチで、その人がホストのプロジェクトを `retention_tier='plus'` にし、猶予の 4 列を NULL にする（買ってすぐ切れても 30 日の猶予が付くように）。
- 書いたあと `publish(env, waitUntil, "user:" + userId)` で、開いている画面に知らせる。

- [ ] **Step 1: 失敗するテストを書く**（`tests/billing.test.ts`。D1 は `startPlanWorker()` のもの、`syncBilling` は直接 import）

```ts
it("お試し中の契約を書く", …) // {active:1, trial:1, will_renew:1, store:"stripe", expires_at: new Date(endsAt).toISOString()}
it("支払いの猶予中はプラスのまま", …) // status:"in_grace_period", givesAccess:true → active:1
it("やめても、期限まではプラス", …) // autoRenewal:"will_not_renew" → active:1, will_renew:0
it("契約が終わったら active だけ 0 にする", …)
it("2 つの契約があれば、長く続くほうを書く", …)
it("plus の付いていない契約は数えない", …)
it("手で付けたプラスは変えない", …) // manual の行が前後で toEqual
it("退会済みと知らない ID では行を作らない", …)
it.each([401, 429, 500, "timeout", "形の違う応答"])("%s では投げ、行を変えない", …)
it("有効な行があるのに 404 なら投げ、行を変えない", …)
it("あとから始めた問い合わせの結果が残る", …) // 1 回目の応答を止め、2 回目を先に終わらせる
it("プラスになったら、ホストのプロジェクトの猶予を消し、保存をプラスにする", …)
it("sandbox の設定では environment=sandbox で問い合わせる", …)
```

- [ ] **Step 2: 失敗を確かめる** — `bun run --cwd apps/server build && bunx vitest run tests/billing.test.ts` → モジュールが無くて FAIL
- [ ] **Step 3: `revenuecat.ts`、`billing.ts`、`publish` を実装する**
- [ ] **Step 4: 通ることを確かめる** — 同じコマンド → PASS
- [ ] **Step 5: コミット** — `feat(api): read subscriptions from RevenueCat`

### Task 3: Webhook

**Files:**
- Create: `apps/server/src/revenuecat-webhook.ts`
- Modify: `apps/server/src/index.ts`
- Test: `tests/revenuecat-webhook.test.ts`

**Interfaces:**
- Consumes: `syncBilling`、`billingReady`
- Produces: `POST /api/webhooks/revenuecat`、`export async function revenueCatWebhook(request: Request, env: Env, waitUntil): Promise<Response>`、`export function webhookUserIds(event: unknown): string[]`

決めたこと:
- このパスの POST だけ、Origin の確認と回数制限を外す。代わりに本文 64KB の上限と認証を付ける。
- `REVENUECAT_WEBHOOK_SECRET` か `billingReady` が欠けていれば 404。`Authorization` の値が Secret と違えば 401（SHA-256 にしてから、長さによらず同じ時間で比べる）。認証の前に D1 と RevenueCat に触らない。
- `webhookUserIds` は `app_user_id`、`original_app_user_id`、`aliases`、`transferred_from`、`transferred_to` を集め、重複と `$RCAnonymousID:` で始まるものを除く。件数では切り捨てない（本文の上限 64KB だけ）。
- `event.environment` があって今の設定と違えば、何もせず 200。`TEST` も 200。
- `user` の表にある ID だけ、10 人ずつ `syncBilling` する。1 つでも失敗したら 500（RevenueCat がやり直す）。知らせに出てきた利用者を RevenueCat が知らない（404）のも失敗とする（プロジェクト ID の間違いで、買った人を黙って見落とさないため）。ログは `revenuecat_webhook_failed` と `reason`。

- [ ] **Step 1: 失敗するテストを書く**
  - 値が違う／無い → 401 で、RevenueCat への呼び出しが 0 回
  - Secret が未設定 → 404
  - `Origin` が無くても、`Sec-Fetch-Site: cross-site` でも届く。同じ IP の 241 回目も断られない
  - 正しい知らせ → 200 で、行が RevenueCat の応答どおり（**本文の期限ではない**）
  - `EXPIRATION` のあとに古い `RENEWAL` が届いても、`active=0` のまま
  - `TRANSFER` → 渡した人と受けた人の両方を取り直す
  - 環境が違う、`TEST`、知らない ID → 200 で行が増えない
  - RevenueCat が 500 → 500
  - 64KB を超える本文 → 413、JSON でない本文 → 400
- [ ] **Step 2: 失敗を確かめる** — `bun run --cwd apps/server build && bunx vitest run tests/revenuecat-webhook.test.ts` → 404 で FAIL
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通ることを確かめる** — `tests/integration.test.ts` も一緒に動かす → PASS
- [ ] **Step 5: コミット** — `feat(server): receive RevenueCat webhooks`

### Task 4: 届かなかった知らせを拾う

**Files:**
- Modify: `packages/api/src/billing.ts`、`apps/server/src/index.ts`（`*/5` の Cron の `Promise.allSettled` に足す）、`docs/OPERATIONS.md`、`docs/STATUS.md`
- Test: `tests/billing.test.ts`

**Interfaces:**
- Produces: `export async function resyncBilling(env: Env, waitUntil, now = new Date()): Promise<number>`（確かめた人数）

対象は `source='revenuecat'` の行で、1 回に 10 人まで。
- 優先: `active=1` のまま期限を過ぎて 16 日以内。`updated_at<=now-1時間`
- ほか: 期限の前・期限の無い有効な行と、終わった（または期限を過ぎた）行で期限から 60 日以内。`updated_at<=now-1日`。返金と、終わったあとの再開の知らせを拾うため。10 人のうち 2 人分は必ずこちらに空け、優先の人が失敗し続けても止まらないようにする
- それぞれの中では無作為（古い順だと、失敗し続ける人が枠を埋め、ほかの人に順番が回らない）

1 人の失敗でほかを止めず、最後にまとめて投げる。失敗した人は `updated_at` を変えない。`billingReady` でなければ何もしない。

- [ ] **Step 1: 失敗するテストを書く** — 更新済みの人は新しい期限になる／終わった人は `active=0` になる／1 時間以内に確かめた人は呼ばない／期限から 60 日たった行は呼ばない／優先の人が多くても、ほかの人の 2 人分が残る／終わったあとに契約し直した人がプラスに戻る／1 人が 500 でも次の人は直り、関数は投げる／鍵が無ければ呼び出し 0 回
- [ ] **Step 2: 失敗を確かめる** — `bunx vitest run tests/billing.test.ts`
- [ ] **Step 3: 実装する**
- [ ] **Step 4: PR #127 から持ち越したテストを `tests/storage-limits.test.ts` に足す** — 容量の上限を超えているホストが、添付のあるタスクを自分の別のプロジェクトへ移しても、断られず、添付が残る（今の動きを固定するだけ。失敗したら、直す前に持ち主に報告する）。**結果: 前からある不具合で断られた。PR A には入れず、直すかどうかを持ち主に確認中**
- [ ] **Step 5: `docs/OPERATIONS.md` に「RevenueCat の知らせと見直し」（設定する値の名前、ログの読み方、手で直す方法）を書き、`docs/STATUS.md` を直す**（「プランの土台と上限」の節の「本番は未反映」も、2026-12-27 に公開済みと直す）
- [ ] **Step 6: 全体を確かめる** — `bun run check-types && bunx biome check apps packages tests scripts e2e && bun run test` → 成功
- [ ] **Step 7: コミットし、`/code-review` → PR A** — `feat(server): recheck overdue subscriptions`

---

## PR B: Web の購入のページと、契約の管理（`feat/web-billing-page`）

### Task 5: 購入のページの API

**Files:**
- Modify: `packages/shared/src/plans.ts`、`packages/api/src/plan.ts`、`packages/api/src/billing.ts`、`packages/api/src/revenuecat.ts`、`packages/api/src/routers/index.ts`、`scripts/preflight.ts`
- Test: `tests/billing.test.ts`、`tests/plans.test.ts`

**Interfaces:**
- Produces（shared）:

```ts
export type BillingStore = "web" | "app_store" | "play_store";
export const TRIAL_DAYS = 14;
// PlanStatus に足す
store: BillingStore | null; // 手で付けたプラスとフリーは null
manageOnWeb: boolean; // Web の契約が、フリーでもまだ請求しうる（支払いのやり直し）。「お支払いと解約」を出す
canBuy: boolean; // plan.checkout が null でなく、今がフリー
export type PlusCheckout = { userId: string; email: string; key: string; plan: Plan };
```

- Produces（RPC）: `plan.checkout(): PlusCheckout | null`（切り替えが切れている・鍵が無いときは null）、`plan.refresh(): { plan: Plan; unpaid: boolean }`、`plan.manage(): { url: string }`
- Produces（`revenuecat.ts`）: `managementUrl(env, subscriptionId): Promise<string>`（`GET /projects/{project}/subscriptions/{id}/authenticated_management_url`）

決めたこと:
- `plan.refresh` は `syncBilling` のあと、今のプランを返す。RevenueCat の枠（1 分 480 回）を 1 人で使い切らないよう、`request_limits` に `billing:<利用者 ID>` で 1 分 10 回まで。超えたら `TOO_MANY_REQUESTS`。
- `plan.status` の `store` は、手で付けたプラスの行があっても、有効な `revenuecat` の行から読む（手のプラスと Web の契約が両方ある人にも、解約の入り口を出すため）。`subscriptions.store` の `'stripe'` は、RevenueCat の Web の契約（`rc_billing`）を指す。
- `unpaid` は、フリーで、Web の契約の支払いのやり直しが続いているとき（`in_billing_retry`）だけ true。RevenueCat は、猶予の 14 日を過ぎても最長 30 日まで請求をやり直す。その間に新しく買うと、前の契約が生き返って二重に請求されうるため、購入のページは買わせずに、契約の管理へ案内する。`plan.manage` も、この契約の URL を返す。
- `plan.manage` は、有効な Web の契約（`rc_billing`）の URL を返す。無ければ `NOT_FOUND`「Web で購入した契約が見つかりません。すでに終了している可能性があります。」。URL は 1 回だけ・5 分だけ有効なので、保存も記録もしない。`https:` 以外なら投げる。
- `preflight`: `REVENUECAT_WEB_KEY` が `rcb_sb_` で始まる、または `REVENUECAT_ENVIRONMENT` が `"sandbox"` なら公開を止める。

- PR A からの持ち越し（別のコミットにする）: 終わった契約（`active=0`）の人に RevenueCat が 404 を返したら、`updated_at` だけを問い合わせの開始時刻に進める（新しい行には負ける。有効な行と、行の無い人は今のまま）。進めないと、1 日 1 回の見直しが 5 分ごとになる。あわせて、`tests/billing.test.ts` の「契約が終わったら active だけ 0 にする」は、2 回の同期の時刻を固定して分ける。

- [ ] **Step 0: 持ち越しを直す** — 404 のあと、次の見直しでその人を呼ばないテストを書き、失敗を確かめてから直す。コミット — `fix(api): count a 404 as a check of an ended purchase`
- [ ] **Step 1: 失敗するテストを書く** — `checkout` が切り替えオフ・鍵なしで null、そろえば本人の ID とメール／`refresh` で買った直後の状態がすぐ `plus` になる／11 回目の `refresh` は 429／`manage` は Web の契約の URL を返し、App Store の契約だけなら 404／`plan.status` の `store` と `canBuy`（フリー・手動・Web・App Store）／preflight が sandbox の鍵を断る
- [ ] **Step 2: 失敗を確かめる** — `bun run --cwd apps/server build && bunx vitest run tests/billing.test.ts tests/plans.test.ts`
- [ ] **Step 3: 実装する**
- [ ] **Step 4: 通ることを確かめる**
- [ ] **Step 5: コミット** — `feat(api): add checkout, refresh and manage for Plus`

### Task 6: 購入のページと、プランの画面からの入り口

**Files:**
- Create: `apps/web/src/lib/purchases.ts`、`apps/web/src/lib/format.ts`、`apps/web/src/lib/reload.ts`、`apps/web/src/components/PlusPage.tsx`、`PlusTerms.tsx`、`ManageButton.tsx`、`e2e/plus-page.spec.ts`、`tests/web-purchases.test.ts`、`tests/web-reload.test.ts`
- Modify: `apps/web/src/main.tsx`（`/plus`）、`apps/web/src/components/PlanSettings.tsx`、`apps/web/src/index.css`、`apps/web/package.json`（`@revenuecat/purchases-js` を `1.84.2` で固定）、`apps/web/vite.config.ts`（PWA の事前の保存から SDK の塊を外す）、`scripts/e2e-server.ts`（`E2E_PLAN_LIMITS=1` のとき、偽の公開の鍵とプロジェクト ID を渡す）

**Interfaces:**
- Consumes: `plan.checkout`、`plan.refresh`、`plan.manage`、`PlusCheckout`、`TRIAL_DAYS`、`PLUS_PRICE`
- Produces（`purchases.ts`）:

```ts
export type PlusOffer = { month: PlusChoice; year: PlusChoice };
export type PlusChoice = { yen: number; trial: boolean; pkg: Package };
/** 円の値段で読む。値段が PLUS_PRICE と違えば投げる。 */
export async function loadOffer(checkout: PlusCheckout): Promise<PlusOffer>;
/** unknown: 支払いが済んだかどうか分からない。 */
export type PurchaseOutcome = "done" | "cancelled" | "already" | "unknown";
export type PaymentForm = {
  /** 支払いがありえないときだけ投げる。 */
  outcome: Promise<PurchaseOutcome>;
  /** フォームをページから外すときに呼ぶ。 */
  leave: () => void;
  /** SDK が何かを描くまで。 */
  drawing: Promise<void>;
  /** running: 支払いの途中。tried: フォームの中のエラーで終わったが、支払いが届いた可能性はある。 */
  payment: () => "none" | "running" | "tried";
  /** 支払いが済んだかもしれないエラーを、SDK が表示しているか。 */
  errorShown: () => boolean;
};
export function openForm(checkout: PlusCheckout, choice: PlusChoice, target: HTMLElement): PaymentForm;
```

決めたこと:
- SDK は `await import("@revenuecat/purchases-js")` で、`/plus` を開いたときだけ読む（圧縮後 約 330KB）。`Purchases.configure({ apiKey, appUserId })`、`getOfferings({ currency: "JPY" })` の `current.monthly`・`current.annual`、`purchase({ rcPackage, htmlTarget, customerEmail, selectedLocale: "ja", defaultLocale: "ja", skipSuccessPage: true })`。
- 値段は `price.amountMicros / 1_000_000` と `currency === "JPY"` を `PLUS_PRICE` と比べ、請求の周期（`period`）が 1 か月・1 年であることと、初回だけの値段や値引きが無いことも見て、違えば売らない（「準備中」と出し、`console.error`）。お試しは `freeTrialPhase !== null`（使い終えた人には null が返る）。
- `ErrorCode.UserCancelledError` → `"cancelled"`、`ProductAlreadyPurchasedError` → `"already"`。ほかのエラーは、カードの入力欄（Stripe の iframe）が一度も出ていなければ投げ、出たあとなら `"unknown"`。カードが通ったあとでも、SDK は結果を読めないとエラーにするため。
- SDK は、エラーのとき自分のエラー画面に切り替え、そのボタンが押されるまで `purchase()` の結果を返さない。そこで、入力欄が出たあとに消え、フォームに中身が残っている状態が 1 秒続いたら `"unknown"` にする。その間に「購入をやめる」を押したときも同じ。入力欄は、支払いの処理中も残る。
- フォームの中に出るエラー（カードが断られたなど）では、入力欄が残る。支払いを試したあとに「購入をやめる」を押したら、すぐには購入のボタンに戻さず、`plan.refresh` を 3 秒おきに 3 回呼んで、反映が無いことを確かめてから戻す。確かめられなければ `"unknown"` と同じ画面にする。1 分 10 回の上限に当たったとき（続けて断られたときなど）は「確かめられなかった」に入れず、10 秒おきに最大 1 分待って、続きから確かめる。
- 支払いの途中で「購入をやめる」を押したときは、3 回確かめて反映が無くても、購入のボタンに戻さず `"unknown"` と同じ画面にする（「まだ見つからない」は「支払っていない」ではないため）。あとで支払いが済んだと分かれば「お申し込みは完了しています」に替える。
- 支払いの途中かどうかは、SDK が入力欄に重ねる読み込み中の印（`.rcb-modal-loader`）で見分ける。Apple Pay などのウォレットは `submit` を送らないが、この印は出る。SDK の版を上げるときは、この印が残っているかを E2E で確かめる。
- フォームを開くたびに、SDK のインスタンスを新しく作る。1 つのインスタンスは最後に始めた手続きしか覚えず、前のフォームと取り違えるため。`close()` をしても、前のフォームの支払いの確認は続く。`Package` は別のインスタンスで読んだものを渡してよい。
- 読み込み中に閉じたフォームがあれば、その読み込みが終わるまで次を開かない（最大 10 秒。過ぎたら失敗とする）。SDK はカードの入力欄の場所をページ全体から探すので、前のフォームが、次のフォームの場所に自分の入力欄を出してしまうため。
- 購入のボタンを押したら、先に `plan.refresh` を呼ぶ。もうプラスなら SDK を開かず、「すでにプラスです」と出す。`unpaid` なら SDK を開かず、「前の契約のお支払いを確認できていません。「お支払いと解約」で、カードの変更か解約をしてください。」と「お支払いと解約」を出す（もう一度買うと、二重に請求されうるため）。
- フォームを開く直前に、商品（お試しの有無）と `checkout` も、この順に読み直す。`checkout` が最後なのは、待っている間にログインが切れたり販売が終わったりしても、フォームを開かないため。お試しの有無が画面と違えば開かず、新しい内容と「お申し込みの内容が変わりました。確かめてから、もう一度押してください。」を出す（別の端末でお試しを使ったあとに、「14 日間無料」のまま申し込ませないため）。
- `"done"`・`"already"`・`"unknown"` のあとは `plan.refresh` を 2 秒おきに最大 5 回。反映されなければ、次の文と「もう一度確かめる」を出す。**購入のボタンは、ページを読み込み直すまで出さない。**
  - `"done"`: 「お申し込みは完了しています。反映まで数分かかることがあります」（お試しでは支払いがまだ無いので、「お支払い」と書かない）
  - `"already"`・`"unknown"`: 「お支払いが完了したか、確認できませんでした。数分待ってから「もう一度確かめる」を押してください。プラスにならないときは、ページを読み込み直すと、もう一度申し込めます。」
  - `"already"` で `unpaid` が返ったら、上の「前の契約の…」に切り替える
- ログインしていなければ、「このページを使うには、ログインしてください。」とログインの画面（`/`）への案内だけを出す。`checkout` が null なら「今は購入できません」と「お支払いと解約」（販売を止めている間も、支払いに失敗した契約に行けるように）。
- フォームを開いたあとは、`checkout` の読み直しが null や 401 になっても、購入の画面を残す。
- 読み込みに失敗したときの「再読み込み」は、新しい版の Service Worker があれば切り替えてから読み込み直す。ただの再読み込みでは古い版が開き、公開で消えた SDK のファイルを探し続けるため。切り替えの確認で「キャンセル」を押したら、読み込み直さない。

購入のボタンの上に、必ず出す内容（月／年と、お試しの有無で変わる）:

| 項目 | 文 |
|---|---|
| 内容 | コトセト プラス（月払い）／（年払い） |
| 値段 | 月 ¥480（税込）／年 ¥4,800（税込） |
| お試し | 14 日間無料。○年○月○日までに解約すれば、料金はかかりません |
| 支払いの時期 | お試しが終わる ○年○月○日 に最初のお支払い。その後は毎月（毎年）自動で更新されます／お試しなし: 今日が最初のお支払いです。その後は… |
| 支払い方法 | クレジットカードなど（Stripe の画面で入力します。コトセトはカードの番号を受け取りません） |
| 解約 | 「設定」→「プラン」からいつでも解約できます。解約しても、支払い済みの期間の終わりまで使えます |
| 返金 | 途中で解約しても、日割りの返金はありません |
| リンク | 利用規約・プライバシーポリシー・特定商取引法に基づく表記（`/legal/commerce`。ページは PR D） |

プランの画面（`PlanSettings.tsx`）:
- `canBuy` → 「プラスにする」（`/plus` へのリンク）
- `manageOnWeb` → 「お支払いと解約」（`plan.manage` の URL を同じタブで開く）。フリーでも出し、`canBuy` なら「プラスにする」と並べる。ストアの案内とも、両方当てはまれば並ぶ
- `store` が `app_store`／`play_store` → 「App Store（Google Play）で購入しています。解約は、ストアの設定から行ってください」
- `expiresAt` が過去なのにプラスで、`willRenew` → 期限の代わりに「お支払いを確認しています。カードの期限切れなどがないか、お確かめください」。`willRenew` でなければ「期限：…」のまま
- `apps/web/src/lib/workspace.ts` の `refresh()` で `plan-status` も読み直す（プラスのまま更新・解約したとき、開いている画面の期限と自動更新の表示が古いまま残るため）。E2E で確かめる

- [ ] **Step 1: `tests/web-purchases.test.ts` を書く**（SDK は `vi.mock`）— 円の値段とお試しの有無を読む／値段が ¥500 なら投げる／通貨が USD なら投げる／`purchase` に `selectedLocale: "ja"` とメールが渡る／中止・購入済み・結果が分からないとき／フォームごとに新しいインスタンス
- [ ] **Step 2: 失敗を確かめる** — `bunx vitest run tests/web-purchases.test.ts`
- [ ] **Step 3: `purchases.ts` を実装し、通す**
- [ ] **Step 4: `e2e/plus-page.spec.ts` を書く**（`api.revenuecat.com` の応答は `page.route` で返す。カードの入力より先は、代わりの SDK か、本物の SDK と代わりの Stripe で確かめる）— 月と年で文と日付が変わる／お試しを使った人には「今日が最初のお支払い」／別のタブで買った（`refresh` が `plus`）なら SDK を開かず「すでにプラスです」／購入のあと反映が遅れても、購入のボタンが戻らない／ログアウト中／375px の幅で横にはみ出さない／プランの画面の 4 通りの入り口
- [ ] **Step 5: ページと入り口を実装し、通す** — `E2E_PLAN_LIMITS=1 bunx playwright test e2e/plus-page.spec.ts e2e/plan-limits.spec.ts` → PASS
- [ ] **Step 6: 全体を確かめる**（タスク 4 の Step 6 と同じ）。ビルドの結果で、SDK が最初に読む JS に入っていないことも見る
- [ ] **Step 7: コミットし、`/code-review` → PR B** — `feat(web): sell Plus on its own page`

---

## PR C: 退会のときの解約（`feat/billing-closure`）

### Task 7: 退会のあと、必ず請求を止める

**Files:**
- Create: `packages/db/migrations/0030_billing_closures.sql`
- Generate: `packages/db/src/migrations/<timestamp>_billing_closures/`（`packages/db` で `bunx drizzle-kit generate --name billing_closures`）
- Modify: `packages/db/src/schema/app.ts`、`packages/api/src/revenuecat.ts`、`packages/api/src/billing.ts`、`packages/api/src/account.ts`、`apps/server/src/revenuecat-webhook.ts`、`apps/server/src/index.ts`（`*/5` の Cron）、`docs/OPERATIONS.md`
- Test: `tests/billing-closure.test.ts`、`tests/account-deletion.test.ts`

**Interfaces:**
- Produces: 表 `billing_closures(user_id text primary key, created_at text not null, attempts integer not null default 0, next_attempt_at text not null, known integer not null default 0)`。`user` への外部キーは付けない（退会した人の ID と `known` だけを、解約が済むまで持つ）。`known` は、退会のときに `subscriptions` に `revenuecat` の行があったこと（行は、RevenueCat がその利用者を知っていると答えたときにだけできる）。
- Produces（`revenuecat.ts`）: `cancelSubscription(env, subscriptionId): Promise<void>`（`POST /projects/{project}/subscriptions/{id}/actions/cancel`）、`deleteCustomer(env, userId): Promise<void>`（`DELETE /projects/{project}/customers/{id}`。404 は成功）
- Produces（`billing.ts`）: `closureStatement(env, userId, now, { delayMs, known, renew }): D1PreparedStatement`、`closeBilling(env, userId, now = new Date()): Promise<void>`、`closeDueBilling(env, now = new Date()): Promise<number>`

決めたこと:
- `billingReady` なら、退会のバッチに `closureStatement` を**いつも**入れる（買った直後で、まだ行が無い人も拾うため）。`billingReady` でなくても、`subscriptions` に `revenuecat` の行がある人は入れる（値が戻ったら Cron が解約する）。
- `closeBilling`: `listSubscriptions(env, userId, "all")` → `store === "rc_billing"` で、`status` が `expired` でなく、`autoRenewal` が `will_not_renew` でないか、`status` が `in_billing_retry`・`in_grace_period` のもの（支払いに失敗し、カードへの請求をやり直している間は、`will_not_renew` でも請求が通りうる）をすべて解約。ふつうに解約済みの `will_not_renew` は飛ばす。退会していない人（`user` の行があり、`deleted_at` が無い）の行は、`closeBilling` も `closeDueBilling` も飛ばす（復元のあとに ID を手で入れ直すため）。`user` の行ごと消えた人は解約する。`created_at` から 1 日たつ前なら、ここまでで行を残し、次を `created_at` の 1 日後にする。1 日後からの回だけ、続けて利用者を消す → 表から消す。`null`（いない）なら解約と利用者の削除は無く、行の扱いは同じ。ただし `known` が 1 の間の `null` は失敗とする（ID の間違いでも 404 になるため）。成功したら `known` を 0 にし、1 だった回は、1 日たっていても利用者と行を消さず、次の回に回す。利用者を消す直前に行の `created_at` を確かめ、途中の知らせで新しくなっていたら消さない。
- 失敗したら `attempts` を 1 増やし、次は `min(5分 × 2^attempts, 24時間)` 後。あきらめない。10 回目からは `billing_closure_stuck` を `console.error`（`attempts` だけを書く）。
- 退会が確定したあと `ctx.waitUntil(closeBilling(…))` で 1 回試し、退会の応答は待たせない。残りは Cron が 1 回 10 人ずつ。
- Webhook の対象が退会済みの人（`deleted_at` がある）なら、`closureStatement` で `created_at` と `next_attempt_at` を新しくして 200（`attempts` と `known` はそのまま。新しい行の `known` は 0）。`CANCELLATION`・`EXPIRATION`・`BILLING_ISSUE` では、待っている行を変えず、無い行だけを足す（解約の知らせで、解約をやり直し続けないため）。
- App Store・Google Play の契約は解約できないので触らない。
- RevenueCat の枠（全員で 1 分 480 回）を、全体でも守る（PR B1 のレビューからの持ち越し。販売を始める前に要る）。1 人の上限（1 分 10 操作、最大 20 回の問い合わせ）だけでは、24 人が同時に使い切ると枠が尽き、Webhook・見直し・退会のときの解約まで 429 になる。本人の操作の合計に上限（1 分 240 回。`manage` は 2 回と数える）を設け、残りをサーバーの処理に空けておく。超えたら、今と同じ `TOO_MANY_REQUESTS`。別々の利用者が同時に呼んでも超えないテストを足す。数えるのは分ごとの固定の窓なので、境目では数秒に 2 分ぶんが通りうる。240 は、それでも 480 に収まる値。
- 退会の直後に成立した購入は、Webhook でしか拾えない。知らせが届かないと請求が続くため、初めの解約が済んでも表からは消さず、約 1 日後にもう一度確かめてから消す（テストの「表が空になる」も、2 回目のあとと読む）。RevenueCat の利用者も、その回まで消さない。先に消すと、カードの本人確認の途中だった購入があとから成立したとき、一覧が 404 になって済んだものと数えられ、請求がずっと続くため。利用者の記録は、退会から約 1 日 RevenueCat に残る。

- [ ] **Step 1: 失敗するテストを書く** — 退会で Web の契約がすぐ解約され、1 日後に利用者が消え、表が空になる／1 日たつまでは利用者を消さない／初めの解約が一覧を読んだあとに成立した購入も、次の回に解約される／解約が 500 なら退会は成功し、表に残り、5 分後の `closeDueBilling` で終わる／退会のバッチが失敗したら、解約を呼ばない／App Store の契約だけなら解約を呼ばず、1 日後に利用者を消す／行が無い人（買った直後）でも解約される／退会のあとに届いた Webhook で、もう一度解約される／鍵が無ければ表に何も入らない／11 人いれば 10 人ずつ
- [ ] **Step 2: 失敗を確かめる** — `bun run --cwd apps/server build && bunx vitest run tests/billing-closure.test.ts`
- [ ] **Step 3: マイグレーションと実装を書く**
- [ ] **Step 4: 通ることを確かめる** — `tests/account-deletion.test.ts tests/account-deletion-schema.test.ts tests/plans-migration.test.ts` も一緒に
- [ ] **Step 5: コミット** — `feat: stop web billing when an account is deleted`

### Task 8: 退会の画面の案内（Web とアプリ）

`prepareDeletion` の `billing` も、手で付けたプラスの有無によらず、有効な `revenuecat` の行から読む。

**Files:**
- Modify: `packages/shared/src/index.ts`（`AccountDeletionPlan` に `billing?: BillingStore`）、`packages/shared/src/account-deletion.ts`、`packages/api/src/account.ts`（`prepareDeletion`）、`apps/web/src/components/AccountDeletionDialog.tsx`、`apps/native/src/app/account-deletion.tsx`、`docs/STATUS.md`
- Test: `tests/account-deletion-steps.test.ts`、`tests/native-account-deletion.test.ts`、`e2e/account-deletion.spec.ts`

**Interfaces:**
- Produces: `export function accountDeletionBillingNote(store: BillingStore): string`

文（確認の段階に、見出し「プラスの契約」で出す）:
- `web`: 「退会と同時に解約します。残りの期間は使えなくなり、返金はありません。」
- `app_store`: 「App Store で購入したプラスは、退会しても解約されません。先に、iPhone の「設定」→ 自分の名前 →「サブスクリプション」から解約してください。」
- `play_store`: 「Google Play で購入したプラスは、退会しても解約されません。先に、Google Play の「定期購入」から解約してください。」

案内のページ（`/account-deletion`）は、だれにでも見えるので、販売の前にはプラスのことを書かない。タスク 9（PR D）に移した。

- [ ] **Step 1: 失敗するテストを書く** — `prepareDeletion` の `billing`（Web・App Store・手動は undefined・フリーは undefined）／3 つの文／アプリの画面が文を出す／E2E で、Web の契約がある人の確認の段階に文が出る
- [ ] **Step 2: 失敗を確かめる → 実装 → 通す**
- [ ] **Step 3: 全体を確かめる**（タスク 4 の Step 6 と、`bunx playwright test e2e/account-deletion.spec.ts`）
- [ ] **Step 4: コミットし、`/code-review` → PR C** — `feat: explain the Plus subscription when leaving`。**マージの前に、持ち主の許可を得て、バックアップと `0030` の適用**

---

## PR D: 規約・表記と、販売の開始（`feat/start-selling-plus`）

### Task 9: 公開ページ

**Files:**
- Modify: `apps/web/src/components/LegalPages.tsx`、`apps/web/src/components/AccountDeletionInfo.tsx`、`apps/web/src/components/PlanSettings.tsx`、`apps/web/src/main.tsx`（`/legal/commerce`）、`apps/web/public/sitemap.xml`
- Test: `e2e/legal-pages.spec.ts`、`e2e/account-deletion.spec.ts`

文は設計書の「規約と表記」に従って案を書き、**持ち主が確認してからマージする**。

- 特定商取引法に基づく表記（`/legal/commerce`）: 販売事業者、運営責任者、所在地、電話番号、メール、価格（税込）、価格のほかにかかるもの（通信料）、支払い方法、支払いの時期、提供の時期（購入のすぐあと）、解約、返金、動作環境。販売事業者・所在地・電話番号の書き方は持ち主が決める。
- 利用規約 第 6 条: 有料プランの内容、自動の更新、お試し（1 人 1 回、終わると自動で有料）、解約（期間の終わりまで使える）、返金、値段を変えるときの事前の知らせ、フリーに戻ったときの扱い（新しく増やせない。30 日の猶予のあと、半年を過ぎた完了タスクが消える）。
- プライバシーポリシー: 2 節に購入の状態（プラン、期限、売り場。カードの番号は受け取らない）。6 節に RevenueCat, Inc.（米国。購入の管理。渡すもの: 利用者 ID、メールアドレス、購入の記録）と Stripe（米国。支払いの処理）。8 節に、完了したタスクはホストのプランにより「半年または 3 年」、退会のあとの売上の記録、RevenueCat には利用者 ID とメールアドレスが退会から約 1 日残ること。
- 案内のページ（`/account-deletion`。タスク 8 から移した）: 「残るもの」と「Google カレンダー」の間に、見出し「プラスを契約している場合」で、次の 3 つを箇条書きで出す。文は `accountDeletionBillingNote` から出し、Web の文だけは、前に「ウェブ版で購入したプラスは、」を付ける（付けないと、どこで買った分のことか分からない）。作ったものは `.superpowers/sdd/2026-12-27-web-billing/public-deletion-section.patch` にある（git の対象外。無ければ、ここから作り直す）。
  - 「ウェブ版で購入したプラスは、退会と同時に解約します。残りの期間は使えなくなり、返金はありません。」
  - 「App Store で購入したプラスは、退会しても解約されません。先に、iPhone の「設定」→ 自分の名前 →「サブスクリプション」から解約してください。」
  - 「Google Play で購入したプラスは、退会しても解約されません。先に、Google Play の「定期購入」から解約してください。」
- 案内のページの「消えるもの」も、メールアドレスなどが RevenueCat に約 1 日残ることと食い違わないようにする（一覧 `ACCOUNT_DELETION_ERASED` は、退会の画面とアプリでも使っている）。
- どのページの下部にも「特定商取引法に基づく表記」のリンクを足す。プランの画面（`PlanSettings.tsx`）にも、利用規約・プライバシーポリシー・この表記へのリンクを置く。

- [ ] **Step 1: E2E に足す** — `/legal/commerce` がログインなしで開く／購入のページの 3 つのリンクが開く／プライバシーポリシーに「完了から1年で削除」が残っていない／`/account-deletion` に「プラスを契約している場合」と 3 つの文が出る
- [ ] **Step 2: 失敗を確かめる → 文を書く → 通す** — `bunx playwright test e2e/legal-pages.spec.ts e2e/account-deletion.spec.ts`
- [ ] **Step 3: 文の案を持ち主に見せ、直す**
- [ ] **Step 4: コミット** — `feat(web): add the commerce disclosure and paid plan terms`

### Task 10: テスト環境での確認と、切り替え

**Files:**
- Modify: `apps/server/wrangler.jsonc`、`docs/OPERATIONS.md`（「切り替えを入れる」と「最初の夜に消えるもの」）、`docs/STATUS.md`
- Test: `tests/plan-retention.test.ts`

- [ ] **Step 1: 手順の SQL のテストを書く** — `UPDATE projects SET retention_tier='plus' WHERE retention_tier='free'` のあと切り替えを入れると、フリーのプロジェクトの 7 か月前の完了タスクが、30 日の猶予とお知らせのあとで消える（それまでは消えない）
- [ ] **Step 2: `docs/OPERATIONS.md` の手順を、この SQL を使う形に書き直す**（SQL はマージの直前に、持ち主の許可を得て実行する）
- [x] **Step 3: テスト環境で、手元のサーバーから通しで確かめる**（sandbox の鍵。カードの番号は Stripe のテスト用。結果を PR に書く。手元には Webhook が届かないので、状態は `plan.refresh` で取り直して見る）
  - 月払いのお試し → すぐプラス → 期限と「無料のお試し中」の表示
  - 日本語の購入画面、円の表示、3D セキュアのテスト用カード、断られるカード
  - お試しを使った人の 2 回目（月 → 年でも）にお試しが付かない
  - 管理の画面での解約 → 期限まではプラス → 期限のあとフリー
  - 支払いの失敗 → 猶予の間はプラス → 猶予のあと、やり直しが続く間は、購入のページが買わせずに「お支払いと解約」を出す（資料では、やり直しの間の `status` がはっきりしない。`in_billing_retry` 以外が返るなら `unpaid` の条件を直す。管理の URL が開けることも見る）
  - 支払いに失敗している間、`auto_renewal_status` が `will_renew` のままか（変わると、プランの画面の「お支払いを確認しています」が出ない）
  - やり直しの間に解約した契約の `status` が、`in_billing_retry` から変わるか（`unpaid` は `status` だけを見るので、変わらないと、解約した人がもう一度買えない）
  - カードを送ったあとに RevenueCat の画面がエラーになる／確認の途中で「購入をやめる」を押す → 二重に支払えない
  - 支払いの確認の途中でフォームをページから外しても、確認が最後まで進むか（進まないと、支払いが済んだかどうかをページが知れない）
  - カードの入力欄を読み込んでいる途中で「購入をやめる」を押すと、支払っていないのに「確認できませんでした」になるか
  - 2 台の端末で購入のページを同時に開いて、両方で支払おうとする。同じページで、閉じたフォームと開き直したフォームの両方でも試す → RevenueCat が 2 つ目の購入を断るか
  - 退会 → 契約がすぐ解約され、約 1 日後に RevenueCat の利用者が消え、次の請求が起きない（**RevenueCat の利用者を消しても、解約が生きていることを Stripe でも見る。** 資料では、利用者を消すと RevenueCat Billing の契約はすぐ解約される。削除はあとから処理される）
  - 支払いをやり直している契約を解約すると、カードへの請求のやり直しが本当に止まるか（止まらないなら、資料にある止め方は利用者を消すことだけなので、1 日待ってから消す今の作りを考え直す）
  - その解約で届く知らせ（Webhook）の種類が `CANCELLATION`・`EXPIRATION`・`BILLING_ISSUE` のどれかか（ほかの種類だと、解約のたびに約 1 日後の確認が延び、終わらない）
  - **結果（2026-12-29）**: 購入から退会までを通しで確かめ、直す点が 3 つ見つかった（`fix/billing-retry-and-grace` の PR で対応。中身は `docs/STATUS.md`）。やり直しの間の `status` は `in_billing_retry` だが、entitlement が空になる。猶予の間は `will_renew` のままで、期限が猶予の終わりに変わる。猶予の間ややり直しの間に解約すると、すぐ `expired` になる。同じ商品の 2 つ目は断られるが、月と年は両方が契約になる。Webhook は手元に届かないので、公開のときに確かめる
- [x] **Step 3b: 本物の応答の形を確かめる** — Step 3 で得た sandbox の契約の一覧（お試し・有効・解約済み・終了）が `responseSchema` で読めることを見る。ID とメールを架空のものに替えた応答を `tests/fixtures` に置き、テストで読む（今のテストは、資料から作った代わりの応答だけを使っているため）
  - **結果**: 7 つの状態の応答を `tests/fixtures/revenuecat.ts` に置いた
- [ ] **Step 3c: `preflight` で確かめる** — `PLAN_LIMITS_ENABLED` が `"true"` なのに `REVENUECAT_PROJECT_ID`・`REVENUECAT_WEB_KEY`・`REVENUECAT_ENVIRONMENT`（`"production"`）のどれかの行が無ければ、公開を止める。`PLAN_LIMITS_ENABLED` そのものも、`"true"` か `"false"` で書いてあることを必須にする。行が無いと、前に公開した値（切り替えの `"true"` や sandbox の値）が残っていても気づけないため（販売だけを止める `""` は通す）。`""` で公開した値が、前の値を本当に上書きすることも、テスト用の Worker で確かめる
- [ ] **Step 4: `wrangler.jsonc` を直す** — `"PLAN_LIMITS_ENABLED"` を `"true"` に変え、次を足す: `REVENUECAT_PROJECT_ID`、`REVENUECAT_WEB_KEY`（本番の鍵）
- [ ] **Step 5: コミットし、`/code-review` → PR D** — `feat: start selling Plus on the web`
- [ ] **Step 6: 知らせた日のあとに、`docs/OPERATIONS.md` の手順でマージする** — 持ち主のアカウントに手でプラスを付ける → バックアップ → Step 1 の SQL → マージ
- [ ] **Step 7: 公開のあとを、すぐに確かめる** — RevenueCat の「テストを送る」で Webhook が 200 を返す（プロジェクト ID が本番に入るのがこの PR なので、マージの前には確かめられない）／持ち主の画面がプラス／別のアカウントで購入のページが開く／次の朝の整理のログ。「テストを送る」は RevenueCat への問い合わせをしないので、プロジェクト ID と鍵は、これだけでは確かめられない。`plan.refresh` か実際の購入で、本番の RevenueCat から 1 回読めることも確かめる。どちらかが失敗したら、まず `REVENUECAT_WEB_KEY` を `""` にして（解約の入り口を残すため）公開し、原因を直す。切り替えも切るのは、1 日以上たっても契約が無いことを確かめてから（`docs/OPERATIONS.md`）

---

## 持ち主の作業（タスク 10 の前まで）

| 作業 | 補足 |
|---|---|
| Cloudflare を Workers Paid にする | 月 $5 から |
| Stripe のアカウント（個人事業主） | 本人確認に日数がかかることがある。先に始めるとよい |
| RevenueCat のアカウント（Pro。月の売上が $2,500 までは無料） | Stripe とつなぐ操作は、アカウントの持ち主だけができる |
| 商品を 2 つ作る | 月 ¥480・年 ¥4,800、JPY。お試し 14 日。お試しの対象は **「Didn't have any subscription yet」**。支払いの猶予は **14 日**。どれもあとから変えられない |
| RevenueCat の設定 | アプリの既定の通貨 JPY、月 ⇄ 年の変更の道、年払いの更新前のメールをオン、購入の引き継ぎは **「Keep with original App User ID」** |
| Stripe の支払い方法のドメインに `kotoseto.com` を足す | Apple Pay・Google Pay のため |
| Secret を 2 つ登録する | `REVENUECAT_SECRET_KEY`（v2。権限は customers と subscriptions の読み書きだけ）、`REVENUECAT_WEBHOOK_SECRET` |
| 特定商取引法の表記の中身 | 販売事業者の名前、所在地、電話番号の書き方 |
| 知らせる時期 | Claude の案: 公開の 14 日前に、今の利用者へ直接知らせる |

手順の書き方と、画面を見ながらの手伝いは Claude が行う。アカウントの作成・支払い・パスワードと鍵の入力は、持ち主が行う。
