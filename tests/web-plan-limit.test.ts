import { ORPCError } from "@orpc/client";
import { expect, it, vi } from "vitest";
import { onPlanLimit, reportPlanLimit } from "../apps/web/src/lib/plan-limit";
import {
  retentionDescription,
  retentionNotice,
  viewLimit,
} from "../packages/shared/src/plans";

const data = { planLimit: "projects", upgrade: "self" } as const;

it("上限の情報があるエラーだけを伝え、解除すると伝えない", () => {
  const listener = vi.fn();
  const stop = onPlanLimit(listener);
  for (const other of [
    new Error("別のエラー"),
    new ORPCError("FORBIDDEN", { message: "権限がありません" }),
    new ORPCError("CONFLICT", { data: { version: 2 } }),
    null,
    "x",
  ])
    reportPlanLimit(other);
  expect(listener).not.toHaveBeenCalled();
  reportPlanLimit(new ORPCError("FORBIDDEN", { data }));
  // An upload answers without oRPC; its error carries the same data.
  reportPlanLimit(Object.assign(new Error("上限です"), { data }));
  expect(listener.mock.calls).toEqual([[data], [data]]);
  // Only a caller with no other place for it passes the reason along.
  reportPlanLimit(new ORPCError("FORBIDDEN", { data }), "上限です");
  expect(listener).toHaveBeenLastCalledWith({ ...data, reason: "上限です" });
  stop();
  reportPlanLimit(new ORPCError("FORBIDDEN", { data }));
  expect(listener).toHaveBeenCalledTimes(3);
});

it("ビューの上限は、切っている間は 12", () => {
  expect(viewLimit(undefined)).toBe(12);
  expect(viewLimit("free")).toBe(4);
  expect(viewLimit("plus")).toBe(12);
});

it("保存期間の文は、切っている間は今のまま", () => {
  expect(retentionDescription(undefined)).toBe(
    "完了したタスクの保存期間は1年間です",
  );
  expect(retentionNotice(undefined)).toBe(
    "タスク保存期間は完了から1年間です。1年を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。",
  );
  for (const plan of ["free", "plus"] as const) {
    expect(retentionDescription(plan)).toBe(
      "完了したタスクの保存期間は、プロジェクトにより半年または3年です",
    );
    expect(retentionNotice(plan)).toBe(
      "タスク保存期間は、プロジェクトにより完了から半年または3年です。期間を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。",
    );
  }
});
