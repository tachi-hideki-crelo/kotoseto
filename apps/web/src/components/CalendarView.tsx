import type {
  AllowFunc,
  DatesSetArg,
  DayCellContentArg,
  DayCellMountArg,
  DayHeaderContentArg,
  EventClickArg,
  EventDropArg,
  EventInput,
  EventMountArg,
} from "@fullcalendar/core";
import jaLocale from "@fullcalendar/core/locales/ja";
import dayGridPlugin from "@fullcalendar/daygrid";
import type { DateClickArg } from "@fullcalendar/interaction";
import interactionPlugin from "@fullcalendar/interaction";
import luxonPlugin from "@fullcalendar/luxon3";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/timegrid";
import {
  calendarTaskRange,
  holidayName,
  type Snapshot,
  shiftTaskPeriod,
  type Task,
  type TaskFields,
  timelineRange,
  tokyoDate,
} from "@taskroom/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCalendarTaskDrop } from "./TaskCalendarDrag";

const calendarPlugins = [
  dayGridPlugin,
  timeGridPlugin,
  interactionPlugin,
  luxonPlugin,
];
const headerToolbar = {
  left: "title",
  center: "",
  right: "prev,next today dayGridMonth,timeGridWeek",
};
const buttonText = { today: "今日", month: "月", week: "週" };
// A holiday tints its day and shows its name in red text: unlike a task, it is
// never a filled bar, so the two cannot be mistaken for each other.
const dayCellClassNames = (info: { date: Date }) =>
  holidayName(tokyoDate(info.date)) ? ["calendar-holiday"] : [];
// Month headers name weekdays, not dates: only the week view marks them.
const dayHeaderClassNames = (info: { date: Date; view: { type: string } }) =>
  info.view.type === "timeGridWeek" ? dayCellClassNames(info) : [];
const dayHeaderContent = (info: DayHeaderContentArg) => {
  const holiday =
    info.view.type === "timeGridWeek"
      ? holidayName(tokyoDate(info.date))
      : null;
  return holiday ? (
    <>
      {info.text}
      <span className="calendar-holiday-name calendar-holiday-header">
        {holiday}
      </span>
    </>
  ) : (
    info.text
  );
};
const eventAllow: AllowFunc = (drop, event) =>
  !event?.extendedProps.hasStart || drop.allDay === event.allDay;
const eventDidMount = (info: EventMountArg) => {
  const label = info.event.extendedProps.label as string;
  info.el.setAttribute("aria-label", label);
  info.el.setAttribute("title", label);
  info.el.dataset.taskId = info.event.id;
};
export default function CalendarView({
  tasks,
  snapshot,
  onOpen,
  onDay,
  onMove,
  disabled,
}: {
  tasks: Task[];
  snapshot: Snapshot;
  onOpen: (task: Task) => void;
  onDay: (date: string) => void;
  onMove: (task: Task, due: Partial<TaskFields>) => Promise<boolean>;
  disabled: boolean;
}) {
  const [week, setWeek] = useState(false);
  const calendar = useRef<FullCalendar | null>(null);
  const container = useRef<HTMLDivElement | null>(null);
  const calendarDrop = useCalendarTaskDrop();
  const dayNodes = useRef(new Set<HTMLElement>());
  const dayCellDidMount = useCallback(
    (info: DayCellMountArg) => {
      dayNodes.current.add(info.el);
      calendarDrop.register(info.el, tokyoDate(info.date));
    },
    [calendarDrop],
  );
  const dayCellWillUnmount = useCallback(
    (info: DayCellMountArg) => {
      dayNodes.current.delete(info.el);
      calendarDrop.unregister(info.el);
    },
    [calendarDrop],
  );
  useEffect(
    () => () => {
      for (const node of dayNodes.current) calendarDrop.unregister(node);
      dayNodes.current.clear();
    },
    [calendarDrop],
  );
  const serializedEvents = JSON.stringify(
    tasks
      .filter((t) => t.dueDate || t.dueAt || t.startDate || t.startAt)
      .map((t) => ({
        id: t.id,
        title: t.title,
        ...calendarTaskRange(t, week),
        extendedProps: {
          hasStart: Boolean(t.startDate || t.startAt),
          label:
            t.startDate || t.startAt
              ? `${t.title} · ${timelineRange(t)?.start}〜${timelineRange(t)?.end}`
              : t.title,
        },
        backgroundColor:
          snapshot.projects.find((p) => p.id === t.projectId)?.color ??
          "#62866b",
        borderColor: "transparent",
        textColor: "#ffffff",
        classNames: t.status === "done" ? ["calendar-event-done"] : [],
      })),
  );
  // Detail/summary query updates must not reset FullCalendar's drag operation.
  // Keep the events array stable until its actual contents change.
  const events = useMemo(
    () => JSON.parse(serializedEvents) as EventInput[],
    [serializedEvents],
  );
  // FullCalendar reuses event nodes after a deadline edit; mount hooks alone
  // leave the tooltip and accessible period label at the previous dates.
  useEffect(() => {
    const labels = new Map(
      events.map((event) => [event.id, event.extendedProps?.label]),
    );
    for (const node of container.current?.querySelectorAll<HTMLElement>(
      ".fc-event[data-task-id]",
    ) ?? []) {
      const label = labels.get(node.dataset.taskId);
      if (typeof label === "string") {
        node.setAttribute("aria-label", label);
        node.setAttribute("title", label);
      }
    }
  }, [events]);
  const interaction = useRef({ tasks, onOpen, onDay, onMove, disabled });
  useEffect(() => {
    interaction.current = { tasks, onOpen, onDay, onMove, disabled };
  }, [tasks, onOpen, onDay, onMove, disabled]);
  const dateClick = useCallback((info: DateClickArg) => {
    interaction.current.onDay(info.dateStr.slice(0, 10));
  }, []);
  const eventClick = useCallback((info: EventClickArg) => {
    const { tasks, onOpen } = interaction.current;
    const task = tasks.find((t) => t.id === info.event.id);
    if (task) onOpen(task);
  }, []);
  const datesSet = useCallback((info: DatesSetArg) => {
    setWeek(info.view.type === "timeGridWeek");
  }, []);
  const dayCellContent = useCallback((info: DayCellContentArg) => {
    const date = tokyoDate(info.date);
    // The week view names holidays in its column headers instead.
    const holiday = info.view.type.startsWith("dayGrid")
      ? holidayName(date)
      : null;
    return (
      <>
        <button
          type="button"
          className="calendar-day-button"
          // The holiday's name is read from the text beside the button.
          aria-label={`${date}のタスクを見る`}
          onClick={(event) => {
            event.stopPropagation();
            interaction.current.onDay(date);
          }}
        >
          {info.dayNumberText}
        </button>
        {holiday && (
          <span className="calendar-holiday-name" data-holiday={date}>
            {holiday}
          </span>
        )}
      </>
    );
  }, []);
  useEffect(() => {
    const node = container.current;
    if (!node) return;
    let width = node.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (Math.abs(node.clientWidth - width) < 1) return;
      width = node.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        calendar.current?.getApi().updateSize(),
      );
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  const eventDrop = useCallback((info: EventDropArg) => {
    const { tasks, onMove, disabled } = interaction.current;
    const task = tasks.find((t) => t.id === info.event.id);
    if (disabled || !task || !info.event.start) {
      info.revert();
      return;
    }
    void onMove(
      task,
      task.startDate || task.startAt
        ? shiftTaskPeriod(task, info.delta)
        : info.event.allDay
          ? { dueDate: info.event.startStr.slice(0, 10), dueAt: null }
          : { dueAt: info.event.start.toISOString(), dueDate: null },
    ).then((ok) => {
      if (!ok) info.revert();
    });
  }, []);
  return (
    <div className="calendar-container" ref={container}>
      <FullCalendar
        ref={calendar}
        plugins={calendarPlugins}
        locale={jaLocale}
        timeZone="Asia/Tokyo"
        initialView="dayGridMonth"
        headerToolbar={headerToolbar}
        buttonText={buttonText}
        height="auto"
        fixedWeekCount={false}
        dayMaxEvents={2}
        firstDay={1}
        editable={!disabled}
        eventDurationEditable={false}
        eventStartEditable={!disabled}
        eventAllow={eventAllow}
        datesSet={datesSet}
        events={events}
        eventDisplay="block"
        dateClick={dateClick}
        dayCellContent={dayCellContent}
        dayCellClassNames={dayCellClassNames}
        dayHeaderClassNames={dayHeaderClassNames}
        dayHeaderContent={dayHeaderContent}
        dayCellDidMount={dayCellDidMount}
        dayCellWillUnmount={dayCellWillUnmount}
        eventClick={eventClick}
        eventDidMount={eventDidMount}
        eventDrop={eventDrop}
      />
      <p className="calendar-caption">
        タスクを日付へドラッグして期限を変更 · 日本時間 ·{" "}
        <span className="calendar-holiday-legend">赤い日付は祝日</span>
      </p>
    </div>
  );
}
