import jaLocale from "@fullcalendar/core/locales/ja";
import dayGridPlugin from "@fullcalendar/daygrid";
import interactionPlugin from "@fullcalendar/interaction";
import luxonPlugin from "@fullcalendar/luxon3";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/timegrid";
import type { Snapshot, Task } from "@taskroom/shared";
export default function CalendarView({
  tasks,
  snapshot,
  onOpen,
  onMove,
  disabled,
}: {
  tasks: Task[];
  snapshot: Snapshot;
  onOpen: (task: Task) => void;
  onMove: (
    task: Task,
    due: { dueDate: string | null; dueAt: string | null },
  ) => Promise<boolean>;
  disabled: boolean;
}) {
  return (
    <div className="calendar-container">
      <FullCalendar
        plugins={[
          dayGridPlugin,
          timeGridPlugin,
          interactionPlugin,
          luxonPlugin,
        ]}
        locale={jaLocale}
        timeZone="Asia/Tokyo"
        initialView="dayGridMonth"
        headerToolbar={{
          left: "title",
          center: "",
          right: "prev,next today dayGridMonth,timeGridWeek",
        }}
        buttonText={{ today: "今日", month: "月", week: "週" }}
        height="auto"
        fixedWeekCount={false}
        dayMaxEvents={2}
        firstDay={1}
        editable={!disabled}
        eventDurationEditable={false}
        eventStartEditable={!disabled}
        events={tasks
          .filter((t) => t.dueDate || t.dueAt)
          .map((t) => {
            const p = snapshot.projects.find((p) => p.id === t.projectId);
            return {
              id: t.id,
              title: t.title,
              start: t.dueAt ?? t.dueDate ?? undefined,
              allDay: !!t.dueDate,
              backgroundColor: p?.color ?? "#62866b",
              borderColor: "transparent",
              textColor: "#ffffff",
              classNames: t.status === "done" ? ["calendar-event-done"] : [],
            };
          })}
        eventClick={(info) => {
          const task = tasks.find((t) => t.id === info.event.id);
          if (task) onOpen(task);
        }}
        eventDrop={(info) => {
          const task = tasks.find((t) => t.id === info.event.id);
          if (!task || !info.event.start) {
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
        }}
      />
      <p className="calendar-caption">期限のあるタスクを表示・日本時間</p>
    </div>
  );
}
