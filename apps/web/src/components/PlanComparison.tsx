import {
  formatStorageBytes,
  MAX_RECURRING_PER_PROJECT,
  PLAN_LIMITS,
  type Plan,
  retentionPeriod,
} from "@taskroom/shared";

export const PLAN_NAMES: Record<Plan, string> = {
  free: "フリー",
  plus: "プラス",
};
type Limits = (typeof PLAN_LIMITS)[Plan];

export const amount = (limit: number | null, unit: string) =>
  limit === null ? "無制限" : `${limit}${unit}`;

const COMPARISON: { label: string; value: (limits: Limits) => string }[] = [
  {
    label: "ホストのプロジェクト",
    value: (limits) => amount(limits.projects, "つ"),
  },
  {
    label: "1プロジェクトの人数（ホストを含む）",
    value: (limits) => amount(limits.members, "人"),
  },
  {
    label: "添付の容量",
    value: (limits) => formatStorageBytes(limits.storageBytes),
  },
  { label: "定期タスク", value: (limits) => amount(limits.recurring, "件") },
  {
    label: "完了したタスクの保存期間",
    value: (limits) => retentionPeriod(limits.retentionMonths),
  },
  {
    label: "Googleカレンダー連携",
    value: (limits) => (limits.calendar ? "使えます" : "使えません"),
  },
  {
    label: "ウィジェットの表示枠",
    value: (limits) => amount(limits.widgets, "個"),
  },
  {
    label: "ビュー（Web・スマホそれぞれ）",
    value: (limits) => amount(limits.views, "件"),
  },
];

export const HOST_PLAN_NOTE =
  "人数・添付の容量・定期タスク・完了したタスクの保存期間は、プロジェクトのホストのプランで決まります。";
export const HOST_TOTAL_NOTE =
  "定期タスクと添付の容量は、自分がホストのプロジェクトの合計です。";
export const RECURRING_NOTE = `「無制限」の定期タスクも、1つのプロジェクトに作れるのは${MAX_RECURRING_PER_PROJECT}件までです。`;

/** What each plan contains. The one list, also for people not signed in. */
export default function PlanComparison() {
  return (
    <table className="plan-comparison">
      <thead>
        <tr>
          <th scope="col">内容</th>
          <th scope="col">{PLAN_NAMES.free}</th>
          <th scope="col">{PLAN_NAMES.plus}</th>
        </tr>
      </thead>
      <tbody>
        {COMPARISON.map(({ label, value }) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td>{value(PLAN_LIMITS.free)}</td>
            <td>{value(PLAN_LIMITS.plus)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
