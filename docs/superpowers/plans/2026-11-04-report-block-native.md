# 通報とブロック PR 3（アプリの画面） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** iOS と Android のアプリで、投稿と人を通報し、人をブロックし、設定から解除できるようにする。ブロック中の人の投稿と通報した投稿を畳み、ログイン画面に同意の文を出し、利用停止の文を出す。

**Architecture:** 新しい部品 `SafetySheet`（メニュー・通報・ブロックを 1 枚にまとめた `ModalSheet`）を、画面ごとに 1 つ置く。行の「…」は対象を選ぶだけにする。投稿を畳む判定は `ThreadChat` が、スナップショットの `blockedUserIds` と、この端末に覚えた通報済みの投稿 ID で行う。サーバーは変えない（Web と同じ API を使う）。

**Tech Stack:** Expo Router、React Native、oRPC クライアント（`apps/native/src/lib/api.ts`）、`expo-sqlite/kv-store`、vitest（`react-dom/server` と host の mock で画面を描く、`tests/native-*.test.ts` の書き方）。

**Spec:** `docs/superpowers/specs/2026-11-01-report-block-design.md`（2 ブロック、3 通報、5 同意の文、PR の分け方の 3）

## Global Constraints

- 通報の理由は `REPORT_REASONS` と `REPORT_REASON_LABELS`（`@taskroom/shared`）をそのまま使い、選択肢は固定にする。
- 詳しい内容は任意で、`maxLength={1000}`。
- 「この人もブロックする」は最初からオン。すでにブロック中の相手には出さず、`block: false` で送る。
- 送ったあとの文: `通報を受け付けました。できるだけ早く確認します。`。ブロックのあとの文: `ブロックしました`。
- 畳んだ文: `ブロック中のユーザーの投稿`（通報しただけの投稿は `通報した投稿`）。押すと、その場で中身と添付が出る。
- ログイン画面の文: `登録すると、利用規約とプライバシーポリシーに同意したことになります。`（利用規約とプライバシーポリシーは、それぞれ端末のブラウザーで開くリンク。`${API_ORIGIN}/terms`、`${API_ORIGIN}/privacy`）
- 利用停止の文: `SUSPENDED_MESSAGE`（`@taskroom/shared`）。
- ブロックしたことは相手に知らせない。解除は「設定 → ブロック中のユーザー」から。
- `blockedUserIds` が無い古いサーバーやキャッシュでも、何も畳まずに動く。
- 投稿の通報とブロックは、他人の、消されていない投稿だけに出す。
- この PR でアプリの版は上げない。Android の配布は別の PR（設計の PR の分け方の 3）。
- サーバーと `apps/web` の動きは変えない（Task 1 の共通化を除く）。

## 計画で決めたこと

1. **`SafetySheet` は画面に 1 つ。** `FlatList` の行ごとに `Modal` を持たせない。行が消えても（ブロックした友だちの行）シートと結果の文が残る。Web の `onNotice` のような分岐が要らない。結果の文は呼び出し側の画面に出す（`onDone(text)`）。
2. **書きかけは、シートを閉じても残す。** 対象を閉じたあとも `target` を持ち続け、`visible` だけを落とす。別の相手を開くと `key` が変わって消える。送れたら消える。
3. **開いた投稿の記憶は `ThreadChat` が持つ。** 行は `FlatList` がスクロールで作り直すので、行の中に state を置くと開いた投稿が閉じる。`revealed: Set<string>` の要素を `` `${label}:${message.id}` `` にする。ラベルが変わる（開いた投稿を通報した）と、自動で畳まれ直す。
4. **Google の拒否は、ログインのブラウザーの中で見せる。** `@better-auth/expo` は `openAuthSessionAsync` の結果の URL を捨てるので、`kotoseto://...?error=` にしてもアプリは読めない（iOS では `Linking` にも届かない）。ライブラリーの処理（Cookie の分割保存など）を自前で書き直すと、一番大事なログインの経路を壊す恐れがある。そこで `errorCallbackURL: ${API_ORIGIN}/` を渡し、PR 2 で作った Web のログイン画面の文（`oauthLoginError`）をそのブラウザーの中に出す。利用者は閉じてアプリに戻る。文は設計どおり出るが、出る場所はアプリの画面ではない。
5. **メールのログインの文は、追加の作業なし。** `AuthFlow` が日本語のメッセージをそのまま出す（`authErrorMessage`）。テストで押さえるだけにする。
6. **通報済みの投稿は `expo-sqlite/kv-store` に、利用者ごとに覚える。** 同期の API（`getItemSync`、`setItemSync`）を使う。新しい順に 500 件。読めないときは、アプリを開いている間だけメモリーで覚える。Web と同じく、ログアウトでは消さない（消すと、ログインし直したときに通報した投稿が開く）。退会のときは消す。
7. **`messageFoldLabel` は `@taskroom/shared` に移す。** Web とアプリで同じ判定を使う。`apps/web/src/lib/reported-messages.ts` は再 export して、Web のコードとテストは変えない。
8. **操作の成功のあとの再読み込みの失敗は、エラーにしない。** 通報もブロックも保存済みで、次の同期で追いつく。Web と同じ。
9. **畳んでいる間は、スレッドのボタンと「…」だけを残す。** 「タスクにする／タスクを見る」は出さない。名前とアイコンは出す。タスクの作成画面の元の投稿（`task/[id].tsx`）は、開いた投稿からしか来ないので変えない。
10. **未読の数は変えない。** アプリはすでにサーバーの `chatStates[...].unread` を使っている。

## Review Focus

- ブロック中の人の投稿が、チャット、スレッドの最初の投稿と返信、検索の結果のどこでも畳まれ、添付も隠れる。スレッドは開ける（Task 3 のテスト）。
- `userId` が無い友だちと、`inviter` が `null` の招待では「…」を出さず、落ちない（Task 4 のテスト）。
- 通信の失敗のあとにもう一度送っても、同じ `operationId` で二重にならない。連打しても 1 回しか送らない（Task 2 のテスト）。
- オフライン（`editable` が偽）では送れず、畳んだ投稿は開ける（Task 2、Task 3 のテスト）。
- 上限（1 日 20 件）や「見つかりません」のエラーで、シートが閉じず、入力が残り、文が出る（Task 2 のテスト）。

---

### Task 1: 通報済みの投稿の記憶と、畳む判定

**Files:**
- Create: `apps/native/src/lib/reported-messages.ts`
- Modify: `packages/shared/src/index.ts`（`messageFoldLabel` を移す）
- Modify: `apps/web/src/lib/reported-messages.ts`（`export { messageFoldLabel } from "@taskroom/shared"`）
- Modify: `apps/native/src/lib/workspace.tsx`（退会のときの掃除）
- Test: `tests/native-reported-messages.test.ts`

**Interfaces:**
- Produces: `messageFoldLabel(input: { own: boolean; deleted: boolean; blocked: boolean; reported: boolean }): string | null`（`@taskroom/shared`）
- Produces: `rememberReportedMessage(userId: string, messageId: string): void`、`useReportedMessageIds(userId: string): readonly string[]`（同じ内容の間は同じ配列を返す）、`clearReportedMessages(userId: string): void`（`apps/native/src/lib/reported-messages.ts`。キーは `kotoseto.reported-messages.${userId}`）

- [ ] **Step 1: 失敗するテストを書く**（`expo-sqlite/kv-store` を mock する）

```ts
it("keeps the newest 500 per user", () => {
  for (let i = 0; i < 501; i++) rememberReportedMessage("u1", `m${i}`);
  const ids = readIds("u1");
  expect(ids).toHaveLength(500);
  expect(ids).not.toContain("m0");
  expect(readIds("u2")).toEqual([]);
});
it("still remembers in memory when storage throws", () => {
  storage.setItemSync.mockImplementation(() => { throw new Error("full"); });
  rememberReportedMessage("u1", "m1");
  expect(readIds("u1")).toContain("m1");
});
it("starts empty on a corrupted value", () => {
  storage.getItemSync.mockReturnValue("{not json");
  expect(readIds("u1")).toEqual([]);
});
it("forgets everything for the user on clear", () => {
  rememberReportedMessage("u1", "m1");
  clearReportedMessages("u1");
  expect(readIds("u1")).toEqual([]);
  expect(storage.removeItemSync).toHaveBeenCalledWith("kotoseto.reported-messages.u1");
});
it("folds blocked first and never folds own or deleted posts", () => {
  const base = { own: false, deleted: false, blocked: true, reported: true };
  expect(messageFoldLabel(base)).toBe("ブロック中のユーザーの投稿");
  expect(messageFoldLabel({ ...base, blocked: false })).toBe("通報した投稿");
  expect(messageFoldLabel({ ...base, own: true })).toBeNull();
  expect(messageFoldLabel({ ...base, deleted: true })).toBeNull();
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test tests/native-reported-messages.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: 実装する。** `apps/web/src/lib/reported-messages.ts` の形に合わせる（メモリーの cache、購読、`useSyncExternalStore`）。`workspace.tsx` の退会の掃除（`clearTaskCache(userId)` と同じ `Promise.allSettled` のうち、退会の経路だけ）で `clearReportedMessages` を呼ぶ。掃除の経路がログアウトと共通なら、退会のときだけ呼ぶ引数を足す。`clearReportedMessages` が投げないこと（失敗はメモリーだけ消す）。

- [ ] **Step 4: 通ることを確かめる**

Run: `bun run test tests/native-reported-messages.test.ts tests/reported-messages.test.ts`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add apps/native/src/lib/reported-messages.ts apps/native/src/lib/workspace.tsx apps/web/src/lib/reported-messages.ts packages/shared/src/index.ts tests/native-reported-messages.test.ts
git commit -m "feat(native): remember reported messages on the device"
```

### Task 2: `SafetySheet`

**Files:**
- Create: `apps/native/src/components/SafetySheet.tsx`
- Test: `tests/native-safety-sheet.test.ts`

**Interfaces:**
- Consumes: `rememberReportedMessage`（Task 1）、`ModalSheet`、`operationFor`、`api.reports.create`、`api.blocks.add`
- Produces:

```ts
export interface SafetyTarget { userId: string; name: string; messageId?: string }
export function SafetySheet(props: {
  snapshot: Snapshot;
  target: SafetyTarget;
  visible: boolean;
  disabled: boolean;
  onClose: () => void;
  onDone: (text: string) => void; // 成功の文。呼び出し側の画面に出す
  onChanged: () => void; // 成功のあと、呼び出し側が再読み込みする。投げない・待たない
}): JSX.Element;
```

呼び出し側は `<SafetySheet key={`${target.userId}:${target.messageId ?? ""}`} ... />` で描く。

- [ ] **Step 1: 失敗するテストを書く**（host の mock は `tests/native-settings-navigation.test.ts` にならい、`Pressable` の `onPress` を取り出して押す）

```ts
it("sends a report with the also-block default and clears the draft", async () => {
  // 理由「嫌がらせ・いじめ」を選んで送信
  expect(api.reports.create).toHaveBeenCalledWith(expect.objectContaining({
    targetUserId: "u2", messageId: "m1", reason: "harassment", note: "", block: true,
  }));
  expect(onDone).toHaveBeenCalledWith("通報を受け付けました。できるだけ早く確認します。");
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(remembered("u1")).toContain("m1");
});
it("does not offer or send a block for someone already blocked", () => {});  // block: false、「ブロックする」が無い
it("cannot send without a reason, and limits the note to 1000", () => {});   // 送信が disabled、maxLength 1000
it("keeps the sheet and the draft and reuses the operation id after a failure", async () => {
  api.reports.create.mockRejectedValueOnce(new Error("通報の数が上限に達しました。時間をおいてください。"));
  // 送信 → 文が alert で出る、onClose は呼ばれない、note が残る
  // もう一度送信 → 1 回目と同じ operationId
});
it("sends only once on a double press", () => {});
it("does nothing while disabled", () => {});                                 // オフライン
it("blocks after the confirmation and says so", async () => {
  // 「ブロックする」→ 説明の文 → 「ブロックする」
  expect(api.blocks.add).toHaveBeenCalledWith(expect.objectContaining({ userId: "u2" }));
  expect(onDone).toHaveBeenCalledWith("ブロックしました");
});
it("does not remember a person report as a message", () => {});              // messageId なし
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test tests/native-safety-sheet.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: 実装する。** `View = "menu" | "report" | "block"`。文は `apps/web/src/components/SafetyMenu.tsx` と同じにする（シートの題 `${name}について`、`通報する`、`ブロックする`、`${name}をブロックしますか？`、`戻る`、`通報の理由`、`詳しい内容（任意）`、`この人もブロックする`、`通報を送信`、`送信中…`、`キャンセル`、説明の文 2 種）。`visible` が真に変わったら `view` を `menu` に戻す（書きかけは残す）。理由は `accessibilityRole="radio"` と `accessibilityState.checked`、チェックは `accessibilityRole="checkbox"`。ボタンの高さは 44 以上。本文は `ScrollView`（`keyboardShouldPersistTaps="handled"`）に入れ、小さい画面とキーボードで送信ボタンが隠れないようにする。`lock` は `useRef`。`operationFor` と `Crypto.randomUUID` を使い、成功で捨てる。エラーは `errorMessage`。

- [ ] **Step 4: 通ることを確かめる**

Run: `bun run test tests/native-safety-sheet.test.ts`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add apps/native/src/components/SafetySheet.tsx tests/native-safety-sheet.test.ts
git commit -m "feat(native): add the report and block sheet"
```

### Task 3: チャットで畳む・通報する

**Files:**
- Modify: `apps/native/src/components/ThreadChat.tsx:613-760`（`messageRow`）
- Test: `tests/native-chat-safety.test.ts`（`tests/native-chat-recovery.test.ts` の mock を流用）

**Interfaces:**
- Consumes: `messageFoldLabel`、`useReportedMessageIds`（Task 1）、`SafetySheet`、`SafetyTarget`（Task 2）

- [ ] **Step 1: 失敗するテストを書く**

```ts
it("folds a blocked author's post and attachment until opened", () => {
  // blockedUserIds: ["u2"]
  expect(row).toContain("ブロック中のユーザーの投稿");
  expect(row).not.toContain("本文");
  expect(row).not.toContain("📎");
  // 「ブロック中のユーザーの投稿」を押す → 本文と添付が出る。もう一度押すと隠れる
});
it("folds a reported post with its own label", () => {});
it("still offers the thread while folded, but not the task button", () => {
  expect(row).toContain("スレッドで返信");
  expect(row).not.toContain("タスクにする");
});
it("folds the thread root, replies and search results alike", () => {});
it("re-folds an opened post once it is reported", () => {});   // revealed のキーにラベルを含む
it("does not fold when the snapshot has no blockedUserIds", () => {});
it("offers 通報・ブロック only on someone else's live post", () => {
  // label「このメッセージの通報・ブロック」: 自分の投稿と消された投稿には無い
});
it("offers it for a former member's post with the name 元メンバー", () => {});
it("shows the outcome text on the chat screen", () => {});
it("can open a folded post while offline", () => {});          // editable: false
```

注: 元メンバーの投稿にも通報は要る（API は投稿の ID で確かめる）。`person` が無い投稿は `name` を `元メンバー` にして「…」を出す。`authorId` が無い投稿には出さない。

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test tests/native-chat-safety.test.ts`
Expected: FAIL

- [ ] **Step 3: 実装する。** `ThreadChat` に `useReportedMessageIds(snapshot.user.id)`、`revealed: Set<string>`、`safety: { target: SafetyTarget; open: boolean } | null`、`notice: string | null` を足す。本文と添付の部分を、ラベルがあって開いていないときは「`${label}　表示する`」のボタン（`accessibilityState.expanded`）にする。「…」のボタンは `actions` の行の最後に置き、`accessibilityLabel="このメッセージの通報・ブロック"`、最小 44pt の押せる範囲（`hitSlop` でよい）。`SafetySheet` は `FlatList` の外に 1 つ描く。`onChanged` は既存の `refreshAfterWrite` を、失敗を握りつぶして呼ぶ。`notice` は `accessibilityLiveRegion="polite"` で一覧の上に出し、次の送信か操作で消す。

- [ ] **Step 4: 通ることを確かめる**

Run: `bun run test tests/native-chat-safety.test.ts tests/native-chat-recovery.test.ts`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add apps/native/src/components/ThreadChat.tsx tests/native-chat-safety.test.ts
git commit -m "feat(native): fold blocked and reported posts and report from chat"
```

### Task 4: ともだち・招待・メンバー・設定

**Files:**
- Modify: `apps/native/src/app/friends.tsx`
- Modify: `apps/native/src/app/project/[id].tsx:385-455`
- Create: `apps/native/src/app/blocked-users.tsx`
- Modify: `apps/native/src/app/settings.tsx`（「ブロック中のユーザー」の行）
- Test: `tests/native-friends-safety.test.ts`、`tests/native-blocked-users.test.ts`、`tests/native-settings-navigation.test.ts`

**Interfaces:**
- Consumes: `SafetySheet`、`SafetyTarget`（Task 2）。`api.blocks.list()` は `{ userId, name, image, ... }[]`、`api.blocks.remove({ userId, operationId })`。`Friend.userId` は無いことがある。`ReceivedInvitation.inviter` は `(FriendCandidate & { id: string }) | null`。

- [ ] **Step 1: 失敗するテストを書く**

```ts
// tests/native-friends-safety.test.ts
it("offers 通報・ブロック on a friend and on a received invitation", () => {
  // accessibilityLabel `${name}の通報・ブロック`
});
it("offers nothing for a friend without userId or an invitation without inviter", () => {});
it("hides blocked people from チームのメンバー", () => {});
it("keeps the outcome text after the blocked friend's row is gone", () => {});
it("hides ともだちリストに追加 for a blocked member but keeps the menu", () => {}); // project/[id]
it("offers no menu on the user's own member row", () => {});                        // project/[id]

// tests/native-blocked-users.test.ts
it("lists blocked people with name and avatar", () => {});
it("says when there is nobody blocked", () => {
  // ブロック中のユーザーはいません。
});
it("shows the error and a retry when the list fails to load", () => {});
it("unblocks one person and removes the row", async () => {
  // accessibilityLabel `${name}のブロックを解除`。文字は「解除」
});
it("keeps a per-person operation id and error, and does not hold up another row", async () => {
  // A の失敗 → `${name}のブロックを解除できませんでした。…`。A の再試行は同じ operationId。B は押せる
});
it("disables 解除 while offline", () => {});

// tests/native-settings-navigation.test.ts に追加
// 「ブロック中のユーザー」→ router.push("/blocked-users")
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test tests/native-friends-safety.test.ts tests/native-blocked-users.test.ts tests/native-settings-navigation.test.ts`
Expected: FAIL

- [ ] **Step 3: 実装する。** 「…」はそれぞれの画面の既存の `styles.button` / `styles.outlineButton` に合わせる。`friends.tsx` の `onChanged` は `workspace.refresh(true)` のあと `setRevision`、`onDone` は `setNotice`。`[id].tsx` の `onDone` は既存の `setNotice`。設定の行は `icon="friends"`、説明は `ブロックした人の確認と解除`、「ともだちリスト」の次に置く。`blocked-users.tsx` は `friends.tsx` の画面の組み立て（`SettingsHeader title="ブロック中のユーザー" fallback="/settings"`、`disabled={!workspace.editable}`）にならい、解除の処理は `apps/web/src/components/BlockedUsersSettings.tsx` と同じ人ごとの `pending`・`errors`・`operations` にする（ID は `Crypto.randomUUID`）。

- [ ] **Step 4: 通ることを確かめる**

Run: `bun run test tests/native-friends-safety.test.ts tests/native-blocked-users.test.ts tests/native-settings-navigation.test.ts`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add apps/native/src/app/friends.tsx "apps/native/src/app/project/[id].tsx" apps/native/src/app/blocked-users.tsx apps/native/src/app/settings.tsx tests/native-friends-safety.test.ts tests/native-blocked-users.test.ts tests/native-settings-navigation.test.ts
git commit -m "feat(native): report and block from people lists and unblock in settings"
```

### Task 5: ログイン画面

**Files:**
- Modify: `apps/native/src/components/AuthPanel.tsx`
- Modify: `docs/STATUS.md`
- Test: `tests/native-auth-panel.test.ts`、`tests/auth-flow.test.ts`

**Interfaces:**
- Consumes: `API_ORIGIN`（`apps/native/src/lib/auth.ts`）、`SUSPENDED_MESSAGE`（`@taskroom/shared`）

- [ ] **Step 1: 失敗するテストを書く**

```ts
// tests/native-auth-panel.test.ts
it("shows the consent sentence with links that open in the device browser", () => {
  // 利用規約 → Linking.openURL(`${API_ORIGIN}/terms`)
  // プライバシーポリシー → Linking.openURL(`${API_ORIGIN}/privacy`)
});
it("sends Google refusals to the web login screen, which explains them", async () => {
  // Googleでログイン → authClient.signIn.social に
  expect(social).toHaveBeenCalledWith({
    provider: "google",
    callbackURL: "/",
    errorCallbackURL: `${API_ORIGIN}/`,
  });
});
it("keeps the sentence on every login mode but the code entry", () => {});

// tests/auth-flow.test.ts
it("shows the suspended message from a refused password sign-in", async () => {
  // request が AuthRequestError(403, SUSPENDED_MESSAGE) を投げる → state.error が SUSPENDED_MESSAGE
});
```

- [ ] **Step 2: 失敗を確かめる**

Run: `bun run test tests/native-auth-panel.test.ts tests/auth-flow.test.ts`
Expected: FAIL（`auth-flow` の文のテストは最初から通ってよい。通ったら、その旨を報告に書く）

- [ ] **Step 3: 実装する。** 文はカードの最後に置く。確認コードの入力中（`confirming`）には出さない。リンクは `Text` の `onPress`（`accessibilityRole="link"`）で `Linking.openURL`。失敗は握りつぶさず `catch` して何もしない（画面は落とさない）。`docs/STATUS.md` の先頭に、この PR の節を足す（入れたもの、確認したこと、未確認のこと、Google の拒否の文はログインのブラウザーの中に出ること）。

- [ ] **Step 4: 通ることを確かめる**

Run: `bun run test tests/native-auth-panel.test.ts tests/auth-flow.test.ts`
Expected: PASS

- [ ] **Step 5: コミットする**

```bash
git add apps/native/src/components/AuthPanel.tsx docs/STATUS.md tests/native-auth-panel.test.ts tests/auth-flow.test.ts
git commit -m "feat(native): show the consent sentence and explain refused Google sign-ins"
```

### Task 6: 全体の検証とシミュレーターでの確認

**Files:** なし（見つかった問題を直すときは、該当のファイルとテスト）

- [ ] **Step 1: 全部のテストと検証を動かす**

Run: `bun run test`、`bun run ci:build`
Expected: どちらも成功（`ci:build` の Lint が gitignore 済みの `apps/native/expo-env.d.ts` で落ちるときは、実行の間だけ scratchpad へ退避する）

- [ ] **Step 2: iOS シミュレーターで確かめる。** ローカルの API（`--remote` は使わない）とテスト用のアカウント（`output/ios-parity/2026-10-29/test-account.md`）で、次を画面で通し、スクリーンショットで確かめる: 投稿の「…」→ 通報（ブロックなし）→ 文と畳み → 開く → ブロック → 畳みの文が変わる → スレッド → 設定 → ブロック中のユーザー → 解除。メンバー一覧、ともだち、届いた招待からのメニュー。ログイン画面の同意の文とリンク。小さい画面（iPhone SE など）とキーボードを出した状態で、送信ボタンに届くこと。ダークモード。

- [ ] **Step 3: Android で確かめる。** エミュレーターか実機で Step 2 の主な流れを通す。動かせないときは、その理由を PR に書く。

- [ ] **Step 4: 本番で確かめることを PR に書く。** ローカルでは試せない Google の拒否は、マージとデプロイのあとに、持ち主のテスト用の Google アカウントで確かめる（ログインのブラウザーの中に利用停止の文が出て、閉じるとアプリのログイン画面に戻る。iOS と Android）。
