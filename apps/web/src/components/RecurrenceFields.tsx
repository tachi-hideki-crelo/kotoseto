import {
  nextRecurrenceIndex,
  RECURRENCE_LABELS,
  type RecurrenceRule,
  recurrenceDates,
  type TaskFields,
  tokyoDate,
} from "@taskroom/shared";
import { useState } from "react";
import { Field } from "./common";

export function RecurrenceFields({
  value,
  onChange,
  anchor,
  disabled,
}: {
  value: RecurrenceRule | null;
  onChange: (value: RecurrenceRule | null) => void;
  anchor: Pick<TaskFields, "dueDate" | "dueAt">;
  disabled: boolean;
}) {
  const [count, setCount] = useState(String(value?.interval ?? 1));
  const [advance, setAdvance] = useState(String(value?.advanceDays ?? 0));
  const index = value ? nextRecurrenceIndex(anchor, value, tokyoDate()) : null;
  const next =
    value && index !== null ? recurrenceDates(anchor, value, index) : null;
  return (
    <section className="recurrence-fields">
      <label className="recurrence-toggle">
        <input
          type="checkbox"
          checked={Boolean(value)}
          disabled={disabled}
          onChange={(event) => {
            setCount("1");
            setAdvance("0");
            onChange(
              event.target.checked
                ? { unit: "month", interval: 1, advanceDays: 0 }
                : null,
            );
          }}
        />
        <span>定期タスクにする</span>
      </label>
      {value && (
        <>
          <div className="recurrence-grid">
            <Field label="繰り返し間隔">
              <div className="recurrence-interval">
                <input
                  aria-label="繰り返し間隔の数"
                  type="number"
                  min={1}
                  max={999}
                  step={1}
                  value={value.unit === "year" ? "1" : count}
                  disabled={disabled || value.unit === "year"}
                  onChange={(event) => {
                    setCount(event.target.value);
                    onChange({
                      ...value,
                      interval: event.target.value
                        ? Number(event.target.value)
                        : Number.NaN,
                    });
                  }}
                />
                <select
                  aria-label="繰り返しの単位"
                  value={value.unit}
                  disabled={disabled}
                  onChange={(event) => {
                    const unit = event.target.value as RecurrenceRule["unit"];
                    if (unit === "year") setCount("1");
                    onChange({
                      ...value,
                      unit,
                      interval: unit === "year" ? 1 : value.interval,
                    });
                  }}
                >
                  {Object.entries(RECURRENCE_LABELS).map(([unit, label]) => (
                    <option key={unit} value={unit}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </Field>
            <Field label="タスクを追加する日">
              <div className="recurrence-interval">
                <span>期限の</span>
                <input
                  aria-label="期限の何日前に追加"
                  type="number"
                  min={0}
                  max={365}
                  step={1}
                  value={advance}
                  disabled={disabled}
                  onChange={(event) => {
                    setAdvance(event.target.value);
                    onChange({
                      ...value,
                      advanceDays: event.target.value
                        ? Number(event.target.value)
                        : Number.NaN,
                    });
                  }}
                />
                <span>日前</span>
              </div>
            </Field>
          </div>
          <p className="form-hint">
            初回はすぐに作成します。2回目以降は未着手で自動追加されます。添付ファイルは初回のタスクに保存されます。
          </p>
          <p className="form-hint" aria-live="polite">
            {next
              ? `次回の期限：${next.deadlineDay.replaceAll("-", "/")} ／ 追加予定：${next.addDate.replaceAll("-", "/")}（日本時間）`
              : "初回の期限と繰り返しを指定すると、次回の追加予定を確認できます。"}
          </p>
        </>
      )}
    </section>
  );
}
