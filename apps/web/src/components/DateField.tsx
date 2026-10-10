import {
  calendarDateGrid,
  shiftCalendarMonth,
  tokyoDate,
  validDateOnly,
} from "@taskroom/shared";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Modal } from "./common";

export function DateField({
  value,
  onChange,
  disabled,
  label = "期限の日付",
}: {
  value: string;
  onChange: (date: string) => void;
  disabled: boolean;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="date-field">
        <input
          type="text"
          aria-label={label}
          aria-haspopup="dialog"
          value={value}
          readOnly
          disabled={disabled}
          placeholder="カレンダーで選択"
          onClick={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setOpen(true);
            }
          }}
        />
        <button
          type="button"
          className="icon-button"
          aria-label={`${label}のカレンダーを開く`}
          disabled={disabled}
          onClick={() => setOpen(true)}
        >
          <CalendarDays size={20} />
        </button>
      </div>
      {open && (
        <DateCalendar
          value={value}
          title={`${label}を選択`}
          onClose={() => setOpen(false)}
          onChange={(date) => {
            onChange(date);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function DateCalendar({
  value,
  title,
  onChange,
  onClose,
}: {
  value: string;
  title: string;
  onChange: (date: string) => void;
  onClose: () => void;
}) {
  const today = tokyoDate();
  const [month, setMonth] = useState(
    (validDateOnly(value) ? value : today).slice(0, 7),
  );
  const monthLabel = `${Number(month.slice(0, 4))}年${Number(month.slice(5))}月`;
  return (
    <Modal title={title} onClose={onClose} closeOnBackdrop>
      <div className="date-calendar">
        <div className="date-calendar-header">
          <button
            type="button"
            className="icon-button"
            aria-label="前の月"
            onClick={() => setMonth((value) => shiftCalendarMonth(value, -1))}
          >
            <ChevronLeft size={23} />
          </button>
          <strong aria-live="polite">{monthLabel}</strong>
          <button
            type="button"
            className="icon-button"
            aria-label="次の月"
            onClick={() => setMonth((value) => shiftCalendarMonth(value, 1))}
          >
            <ChevronRight size={23} />
          </button>
        </div>
        <div className="date-calendar-weekdays" aria-hidden="true">
          {["月", "火", "水", "木", "金", "土", "日"].map((day) => (
            <span key={day}>{day}</span>
          ))}
        </div>
        <fieldset className="date-calendar-grid" aria-label={monthLabel}>
          {calendarDateGrid(month).map((date) => (
            <button
              type="button"
              key={date}
              className={`date-calendar-day ${date.startsWith(month) ? "" : "outside-month"} ${date === today ? "is-today" : ""}`}
              aria-label={`${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`}
              aria-pressed={date === value}
              aria-current={date === today ? "date" : undefined}
              onClick={() => onChange(date)}
            >
              {Number(date.slice(8))}
            </button>
          ))}
        </fieldset>
        <div className="date-calendar-actions">
          <button
            type="button"
            className="toolbar-button"
            onClick={() => onChange(today)}
          >
            今日を選ぶ
          </button>
          <button
            type="button"
            className="toolbar-button"
            onClick={() => onChange("")}
          >
            日付をクリア
          </button>
        </div>
      </div>
    </Modal>
  );
}
