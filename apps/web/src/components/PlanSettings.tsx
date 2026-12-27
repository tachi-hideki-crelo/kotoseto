import { useQuery } from "@tanstack/react-query";
import {
  formatStorageBytes,
  PLAN_LIMITS,
  PLUS_PRICE,
  type Plan,
  type PlanStatus,
  retentionPeriod,
  type Snapshot,
} from "@taskroom/shared";
import { buttonVariants } from "@taskroom/ui/components/button";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { japanDate, yen } from "../lib/format";
import { Button } from "./common";

const PLAN_NAMES: Record<Plan, string> = { free: "フリー", plus: "プラス" };
type Limits = (typeof PLAN_LIMITS)[Plan];

const amount = (limit: number | null, unit: string) =>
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

function expiry(status: PlanStatus): string | null {
  if (status.plan === "free") return null;
  if (!status.expiresAt) return "期限なし";
  // Plus goes on for a while when a renewal is late or its payment failed.
  if (Date.parse(status.expiresAt) <= Date.now())
    return "お支払いを確認しています。カードの期限切れなどがないか、お確かめください";
  const date = japanDate(new Date(status.expiresAt));
  return `${status.willRenew ? "次の更新日" : "期限"}：${date}${status.trial ? "（無料のお試し中）" : ""}`;
}

function ManageButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The Back button may show this page again just as it was left.
  useEffect(() => {
    const shown = () => setBusy(false);
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);
  async function open() {
    setBusy(true);
    setError("");
    try {
      location.assign((await api.plan.manage()).url);
    } catch (error) {
      setError(errorMessage(error));
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        variant="outline"
        className="justify-self-start"
        disabled={busy}
        onClick={() => void open()}
      >
        お支払いと解約
      </Button>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** Where Plus is bought or cancelled, by where it was bought. */
function PlanActions({ status }: { status: PlanStatus }) {
  if (status.canBuy)
    return (
      <a
        className={buttonVariants({
          className: "primary-button justify-self-start",
        })}
        href="/plus"
      >
        プラスにする
      </a>
    );
  if (!status.store) return null;
  if (status.store === "web") return <ManageButton />;
  const store = status.store === "app_store" ? "App Store" : "Google Play";
  return (
    <p className="form-hint">
      {`${store} で購入しています。解約は、ストアの設定から行ってください`}
    </p>
  );
}

export default function PlanSettings({ snapshot }: { snapshot: Snapshot }) {
  const query = useQuery({
    // The plan is part of the key, so a change of plan reads the status again.
    queryKey: ["plan-status", snapshot.user.id, snapshot.plan],
    queryFn: () => api.plan.status(),
    refetchOnMount: "always",
    retry: false,
    // Offline, the default waits without an end. This fails at once instead,
    // and still reads again when the connection is back.
    networkMode: "always",
    refetchOnReconnect: true,
  });
  const status = query.data;
  const failure = (message: string) => (
    <>
      <p className="form-error" role="alert">
        {message}
        {query.isError && errorMessage(query.error)}
      </p>
      <Button
        variant="outline"
        disabled={query.isFetching}
        onClick={() => void query.refetch()}
      >
        再読み込み
      </Button>
    </>
  );
  if (!status)
    return (
      <>
        <h3 className="plan-heading">プラン</h3>
        {query.isPending ? (
          <p role="status">読み込み中…</p>
        ) : (
          failure("プランを読み込めませんでした。")
        )}
      </>
    );
  const { usage } = status;
  const limits = PLAN_LIMITS[status.plan];
  const until = expiry(status);
  const used = [
    ["ホストのプロジェクト", usage.projects, amount(limits.projects, "")],
    ["定期タスク", usage.recurring, amount(limits.recurring, "")],
    [
      "添付の容量",
      formatStorageBytes(usage.storageBytes),
      formatStorageBytes(usage.storageLimitBytes),
    ],
    ["ビュー（Web）", usage.webViews, limits.views],
    ["ビュー（スマホ）", usage.mobileViews, limits.views],
  ] as const;
  return (
    <div className="plan-settings">
      <h3 className="plan-heading">プラン</h3>
      {query.isError &&
        failure(
          "最新の情報を読み込めませんでした。前に読み込んだ内容を表示しています。",
        )}
      <p className="plan-current">
        <span>今のプラン</span>
        <strong>{PLAN_NAMES[status.plan]}</strong>
        {until && <span>{until}</span>}
      </p>
      <PlanActions status={status} />
      <section>
        <h4>使っている量</h4>
        <dl className="plan-usage">
          {used.map(([label, value, limit]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {value} / {limit}
              </dd>
            </div>
          ))}
        </dl>
        <p className="form-hint">
          定期タスクと添付の容量は、自分がホストのプロジェクトの合計です。
        </p>
      </section>
      <section>
        <h4>プランの比較</h4>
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
        <p className="plan-price">
          <span>プラスの値段</span>
          <strong>
            {`月 ${yen(PLUS_PRICE.month)} ／ 年 ${yen(PLUS_PRICE.year)}（税込）`}
          </strong>
        </p>
        <p className="form-hint">
          人数・添付の容量・定期タスク・完了したタスクの保存期間は、プロジェクトのホストのプランで決まります。
        </p>
      </section>
    </div>
  );
}
