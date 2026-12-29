import { TRIAL_DAYS } from "@taskroom/shared";
import { japanDate, yen } from "../lib/format";
import type { PlusChoice, PlusOffer } from "../lib/purchases";

const DAY_MS = 24 * 60 * 60 * 1000;
// RevenueCat charges up to an hour before a period ends. The end can be at any
// hour of its day, so this is the last time that is always early enough.
const LAST_HOUR = "23 時";
export const CANCEL_BY = `前日の ${LAST_HOUR}（日本時間）まで`;
const PERIODS = {
  month: { name: "月払い", unit: "月", every: "毎月" },
  year: { name: "年払い", unit: "年", every: "毎年" },
} as const;
export type Period = keyof typeof PERIODS;
const PERIOD_KEYS = ["month", "year"] as const;

/** What the person agrees to, shown above the button to buy. */
export function Terms({
  period,
  choice,
  now,
}: {
  period: Period;
  choice: PlusChoice;
  now: number;
}) {
  const { name, unit, every } = PERIODS[period];
  const inDays = (days: number) => japanDate(new Date(now + days * DAY_MS));
  const renewal = `その後は、解約するまで、${every}、自動で更新されます`;
  const rows: [string, string][] = [
    ["内容", `コトセト プラス（${name}）`],
    ["値段", `${unit} ${yen(choice.yen)}（税込）`],
  ];
  if (choice.trial)
    rows.push([
      "お試し",
      // CANCEL_BY as a date.
      `${TRIAL_DAYS} 日間無料。${inDays(TRIAL_DAYS - 1)}の ${LAST_HOUR}までに解約すれば、料金はかかりません`,
    ]);
  rows.push(
    [
      "支払いの時期",
      choice.trial
        ? `お試しが終わる ${inDays(TRIAL_DAYS)} に最初のお支払い。${renewal}`
        : `今日が最初のお支払いです。${renewal}`,
    ],
    [
      "支払い方法",
      "クレジットカードなど（Stripe の画面で入力します。コトセトはカードの番号を受け取りません）",
    ],
    ["提供の時期", "すぐに使えます（反映まで数分かかることがあります）"],
    [
      "解約",
      `「設定」→「プラン」からいつでも解約できます。手数料はかかりません。更新日の${CANCEL_BY}に解約すれば、次の料金はかかりません。解約しても、支払い済みの期間の終わりまで使えます`,
    ],
    ["返金", "途中で解約しても、日割りの返金はありません"],
  );
  return (
    <dl className="plus-terms">
      {rows.map(([label, text]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PeriodChoice({
  offer,
  period,
  disabled,
  onChange,
}: {
  offer: PlusOffer;
  period: Period;
  disabled: boolean;
  onChange: (period: Period) => void;
}) {
  return (
    <fieldset className="plus-periods" disabled={disabled}>
      <legend>お支払いの間隔</legend>
      {PERIOD_KEYS.map((key) => (
        <label key={key}>
          <input
            type="radio"
            name="period"
            checked={period === key}
            onChange={() => onChange(key)}
          />
          <span>{PERIODS[key].name}</span>
          <strong>{yen(offer[key].yen)}</strong>
        </label>
      ))}
    </fieldset>
  );
}
