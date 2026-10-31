import { expect, it } from "vitest";
import {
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
