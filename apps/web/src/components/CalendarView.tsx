import type {
  EventClickArg,
  EventDropArg,
  EventInput,
} from "@fullcalendar/core";
import jaLocale from "@fullcalendar/core/locales/ja";
import dayGridPlugin from "@fullcalendar/daygrid";
import type { DateClickArg } from "@fullcalendar/interaction";
import interactionPlugin from "@fullcalendar/interaction";
import luxonPlugin from "@fullcalendar/luxon3";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/timegrid";
import { type Snapshot, type Task, tokyoDate } from "@taskroom/shared";
import { useCallback, useEffect, useMemo, useRef } from "react";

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
  onMove: (
    task: Task,
    due: { dueDate: string | null; dueAt: string | null },
  ) => Promise<boolean>;
  disabled: boolean;
}) {
  const serializedEvents = JSON.stringify(
    tasks
      .filter((t) => t.dueDate || t.dueAt)
      .map((t) => ({
        id: t.id,
        title: t.title,
        start: t.dueAt ?? t.dueDate,
        allDay: !!t.dueDate,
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
  const eventDrop = useCallback((info: EventDropArg) => {
    const { tasks, onMove, disabled } = interaction.current;
    const task = tasks.find((t) => t.id === info.event.id);
    if (disabled || !task || !info.event.start) {
      info.revert();
      return;
    }
    void onMove(
      task,
      info.event.allDay
        ? { dueDate: info.event.startStr.slice(0, 10), dueAt: null }
        : { dueAt: info.event.start.toISOString(), dueDate: null },
    ).then((ok) => {
      if (!ok) info.revert();
    });
  }, []);
  return (
    <div className="calendar-container">
      <FullCalendar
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
        events={events}
        eventDisplay="block"
        dateClick={dateClick}
        dayCellContent={(info) => (
          <button
            type="button"
            className="calendar-day-button"
            aria-label={`${tokyoDate(info.date)}のタスクを見る`}
            onClick={(event) => {
              event.stopPropagation();
              interaction.current.onDay(tokyoDate(info.date));
            }}
          >
            {info.dayNumberText}
          </button>
        )}
        eventClick={eventClick}
        eventDrop={eventDrop}
      />
      <p className="calendar-caption">期限のあるタスクを表示・日本時間</p>
    </div>
  );
}
