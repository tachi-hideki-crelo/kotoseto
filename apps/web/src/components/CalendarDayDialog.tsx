import { useInfiniteQuery } from "@tanstack/react-query";
import {
  isTaskVisible,
  type Snapshot,
  type Status,
  type Task,
  type ViewConfig,
} from "@taskroom/shared";
import { LoaderCircle, Plus } from "lucide-react";
import { api, errorMessage } from "../lib/api";
import { Button, Modal } from "./common";
import TaskDetailRow from "./TaskDetailRow";

export default function CalendarDayDialog({
  date,
  view,
  snapshot,
  projectId,
  mine,
  query,
  online,
  disabled,
  onClose,
  onOpen,
  onStatus,
  onAdd,
}: {
  date: string;
  view?: ViewConfig;
  snapshot: Snapshot;
  projectId: string | null;
  mine: boolean;
  query: string;
  online: boolean;
  disabled: boolean;
  onClose: () => void;
  onOpen: (task: Task) => void;
  onStatus: (task: Task, status: Status) => Promise<boolean>;
  onAdd: () => void;
}) {
  const allowed = snapshot.projects
    .map((project) => project.id)
    .sort()
    .join(",");
  const details = useInfiniteQuery({
    queryKey: [
      "calendar-day",
      snapshot.user.id,
      allowed,
      date,
      projectId,
      mine,
      view,
      query,
      snapshot.layout.completedTaskVisibility,
    ],
    initialPageParam: null as { updatedAt: string; id: string } | null,
    queryFn: ({ pageParam, signal }) =>
      api.tasks.forDay(
        {
          date,
          mine,
          view,
          query,
          completedTaskVisibility: snapshot.layout.completedTaskVisibility,
          ...(projectId ? { projectId } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: online,
    retry: false,
    staleTime: 0,
    gcTime: 60000,
  });
  const tasks = [
    ...new Map(
      (details.data?.pages.flatMap((page) => page.tasks) ?? []).map((task) => [
        task.id,
        task,
      ]),
    ).values(),
  ].filter((task) =>
    isTaskVisible(task, snapshot.layout.completedTaskVisibility),
  );
  const label = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(new Date(`${date}T12:00:00+09:00`));
  return (
    <Modal title={`${label}のタスク`} wide onClose={onClose}>
      <div className="calendar-day-heading">
        <span>
          {view?.title ?? "カレンダー"}
          {details.data ? ` · ${details.data.pages[0].total}件` : ""}
        </span>
        <Button
          className="primary-button"
          disabled={disabled || !snapshot.projects.length}
          onClick={onAdd}
        >
          <Plus size={15} />
          この日にタスクを追加
        </Button>
      </div>
      <section
        className="summary-detail-scroll"
        aria-label="この日のタスク"
        aria-busy={details.isFetching}
      >
        {!online ? (
          <p className="completed-history-empty">
            この日のタスクはオンラインで確認できます。
          </p>
        ) : details.isError && !details.isFetchNextPageError ? (
          <div className="completed-history-empty" role="alert">
            <p>タスクを読み込めませんでした。{errorMessage(details.error)}</p>
            <Button onClick={() => void details.refetch()} variant="outline">
              再読み込み
            </Button>
          </div>
        ) : (
          <>
            {tasks.map((task) => (
              <TaskDetailRow
                key={task.id}
                task={task}
                snapshot={snapshot}
                disabled={disabled || details.isFetching}
                onOpen={onOpen}
                onStatus={onStatus}
              />
            ))}
            {!tasks.length && !details.isFetching && (
              <p className="completed-history-empty">
                この日のタスクはありません。
              </p>
            )}
            {details.isFetching && (
              <p className="completed-history-loading" role="status">
                <LoaderCircle size={16} className="spin" />
                読み込み中…
              </p>
            )}
            {details.isFetchNextPageError && (
              <p className="form-error" role="alert">
                続きのタスクを読み込めませんでした。
              </p>
            )}
            {details.hasNextPage && (
              <div className="completed-history-more">
                <Button
                  disabled={details.isFetching}
                  variant="ghost"
                  onClick={() => void details.fetchNextPage()}
                >
                  さらに表示
                </Button>
              </div>
            )}
          </>
        )}
      </section>
    </Modal>
  );
}
