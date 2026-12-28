import { expect, it } from "vitest";
import {
  accountDeletionBillingNote,
  canContinue,
  confirmationMatches,
  decisionsFrom,
} from "../packages/shared/src/account-deletion";
import {
  type AccountDeletionPlan,
  accountDeletionInput,
} from "../packages/shared/src/index";

const plan: AccountDeletionPlan = {
  blocked: false,
  shared: [
    {
      projectId: "p1",
      name: "一つ目",
      members: [
        { id: "u1", name: "佐藤" },
        { id: "u2", name: "鈴木" },
      ],
    },
    {
      projectId: "p2",
      name: "二つ目",
      members: [{ id: "u1", name: "佐藤" }],
    },
  ],
  solo: [{ projectId: "p3", name: "自分だけ" }],
};

it("continues only when every shared project has a valid choice", () => {
  expect(canContinue(plan, {})).toBe(false);
  expect(canContinue(plan, { p1: { action: "delete" } })).toBe(false);
  expect(
    canContinue(plan, {
      p1: { action: "delete" },
      p2: undefined,
    }),
  ).toBe(false);
  expect(
    canContinue(plan, {
      p1: { action: "transfer", userId: "u2" },
      p2: { action: "delete" },
    }),
  ).toBe(true);
  expect(
    canContinue(plan, {
      p1: { action: "transfer", userId: "u1" },
      p2: { action: "transfer", userId: "u1" },
    }),
  ).toBe(true);
});

it("rejects a transfer target that is not a member of that project", () => {
  expect(
    canContinue(plan, {
      p1: { action: "transfer", userId: "u2" },
      p2: { action: "transfer", userId: "u2" },
    }),
  ).toBe(false);
  expect(
    canContinue(plan, {
      p1: { action: "transfer", userId: "" },
      p2: { action: "delete" },
    }),
  ).toBe(false);
});

it("needs no choice when there is no shared project", () => {
  expect(canContinue({ ...plan, shared: [] }, {})).toBe(true);
});

it("matches the confirmation text after trimming only", () => {
  expect(confirmationMatches("退会する")).toBe(true);
  expect(confirmationMatches(" 退会する ")).toBe(true);
  expect(confirmationMatches("\n退会する\t")).toBe(true);
  expect(confirmationMatches("退会")).toBe(false);
  expect(confirmationMatches("退会 する")).toBe(false);
  expect(confirmationMatches("")).toBe(false);
});

it("builds decisions in plan order that satisfy the API schema", () => {
  const decisions = decisionsFrom(plan, {
    p2: { action: "delete" },
    p1: { action: "transfer", userId: "u2" },
    ignored: { action: "delete" },
  });
  expect(decisions).toEqual([
    { projectId: "p1", action: "transfer", userId: "u2" },
    { projectId: "p2", action: "delete", memberIds: ["u1"] },
  ]);
  expect(
    accountDeletionInput.safeParse({
      decisions,
      confirmation: "退会する",
      operationId: crypto.randomUUID(),
    }).success,
  ).toBe(true);
});

it.each([
  [
    "web",
    "退会と同時に解約します。残りの期間は使えなくなり、返金はありません。",
  ],
  [
    "app_store",
    "App Store で購入したプラスは、退会しても解約されません。先に、iPhone の「設定」→ 自分の名前 →「サブスクリプション」から解約してください。",
  ],
  [
    "play_store",
    "Google Play で購入したプラスは、退会しても解約されません。先に、Google Play の「定期購入」から解約してください。",
  ],
] as const)("says what becomes of a Plus bought on %s", (store, note) => {
  expect(accountDeletionBillingNote(store)).toBe(note);
});
