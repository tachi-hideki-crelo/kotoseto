import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type Snapshot,
  type SummaryCard,
  TASK_SUMMARY_PAGE_SIZE,
  type Task,
} from "@taskroom/shared";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { api, errorMessage } from "../lib/api";
import {
  Avatar,
  Button,
  DueBadge,
  Modal,
  ProjectBadge,
  StatusBadge,
} from "./common";
import { SUMMARY_CARDS } from "./TaskOverview";

type Cursor = { updatedAt: string; id: string };

export default function TaskSummaryDetails({
  card,
  snapshot,
  projectId,
  mine,
  now,
  online,
  onClose,
  onOpen,
}: {
  card: SummaryCard;
  snapshot: Snapshot;
  projectId: string | null;
  mine: boolean;
  now: Date;
  online: boolean;
  onClose: () => void;
  onOpen: (task: Task) => void;
}) {
  const scrollRoot = useRef<HTMLElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const at = now.toISOString();
  const allowedProjects = snapshot.projects
    .map((p) => p.id)
    .sort()
    .join(",");
  const canRead =
    online && (!projectId || snapshot.projects.some((p) => p.id === projectId));
  const details = useInfiniteQuery({
    queryKey: [
      "task-summary-details",
      snapshot.user.id,
      allowedProjects,
      projectId,
      mine,
      card,
    ],
    initialPageParam: null as Cursor | null,
    queryFn: ({ pageParam, signal }) =>
      api.tasks.summaryDetails(
        {
          ...(projectId ? { projectId } : {}),
          mine,
          card,
          at,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: canRead,
    retry: false,
    staleTime: 0,
    gcTime: 60000,
  });
  const { fetchNextPage, hasNextPage, isFetching, isError, refetch } = details;
  const timeSensitive =
    card === "today" || card === "upcoming" || card === "overdue";
  const previousTime = useRef(at);
  useEffect(() => {
    const changed = previousTime.current !== at;
    previousTime.current = at;
    if (changed && canRead && timeSensitive)
      void refetch({ cancelRefetch: false });
  }, [at, canRead, timeSensitive, refetch]);
  useEffect(() => {
    if (
      !canRead ||
      !hasNextPage ||
      isFetching ||
      isError ||
      !sentinel.current ||
      !scrollRoot.current
    )
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void fetchNextPage();
      },
      { root: scrollRoot.current, rootMargin: "100px" },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [canRead, hasNextPage, isFetching, isError, fetchNextPage]);
  const tasks = useMemo(
    () =>
      Array.from(
        new Map(
          (details.data?.pages.flatMap((page) => page.tasks) ?? []).map(
            (task) => [task.id, task],
          ),
        ).values(),
      ),
    [details.data],
  );
  const projects = useMemo(
    () => new Map(snapshot.projects.map((p) => [p.id, p])),
    [snapshot.projects],
  );
  const people = useMemo(
    () => new Map(snapshot.people.map((p) => [p.id, p])),
    [snapshot.people],
  );
  const accessError = isError && !details.isFetchNextPageError;
  const totals = canRead && !accessError ? details.data?.pages[0] : undefined;
  const progress = totals?.total
    ? Math.round((totals.statusCounts.done / totals.total) * 100)
    : 0;
  const { label, description, icon: Icon } = SUMMARY_CARDS[card];
  return (
    <Modal title={label} wide closeOnBackdrop onClose={onClose}>
      <div className="summary-detail-heading">
        <span className={`stat-icon stat-${card}`}>
          <Icon size={22} />
        </span>
        <div>
          <p className="summary-detail-scope">
            {projects.get(projectId ?? "")?.name ?? "すべてのプロジェクト"}
            {mine ? " ・ 自分の担当" : ""}
          </p>
          <p>{description}</p>
        </div>
        {totals && (
          <strong className="summary-detail-total">{totals.total}件</strong>
        )}
      </div>
      {card === "progress" && totals && (
        <section className="summary-detail-progress" aria-label="進捗の内訳">
          <div className="summary-detail-rate">
            <strong>{progress}%</strong>
            <span>
              {totals.statusCounts.done} / {totals.total}件 完了
            </span>
          </div>
          <div
            className="progress-track"
            role="progressbar"
            aria-label="進捗率"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={{ width: `${progress}%` }} />
          </div>
          <dl className="summary-status-counts">
            {(["todo", "in_progress", "done"] as const).map((status) => (
              <div key={status}>
                <dt>
                  <StatusBadge status={status} />
                </dt>
                <dd>
                  <strong>{totals.statusCounts[status]}件</strong>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <div className="summary-detail-list-heading">
        <span>タスク一覧</span>
        <small>更新が新しい順 ・ {TASK_SUMMARY_PAGE_SIZE}件ずつ表示</small>
      </div>
      <section
        className="summary-detail-scroll"
        ref={scrollRoot}
        aria-label={`${label}の一覧`}
        aria-busy={isFetching}
      >
        {!canRead ? (
          <p className="completed-history-empty">
            カードの詳細はオンラインで確認できます。
          </p>
        ) : accessError ? (
          <div className="completed-history-empty" role="alert">
            <p>タスクを読み込めませんでした。{errorMessage(details.error)}</p>
            <Button size="sm" variant="outline" onClick={() => void refetch()}>
              再読み込み
            </Button>
          </div>
        ) : (
          <>
            {tasks.map((task) => (
              <button
                type="button"
                className="summary-detail-task"
                key={task.id}
                onClick={() => onOpen(task)}
                aria-label={`${task.title}の詳細を開く`}
              >
                <span className="summary-detail-task-content">
                  <strong>{task.title}</strong>
                  <span>
                    <StatusBadge status={task.status} />
                    <DueBadge task={task} />
                    <ProjectBadge project={projects.get(task.projectId)} />
                  </span>
                </span>
                <Avatar person={people.get(task.assigneeId ?? "")} />
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ))}
            {!tasks.length && !isFetching && (
              <p className="completed-history-empty">
                該当するタスクはありません。
              </p>
            )}
            {isFetching && (
              <p className="completed-history-loading" role="status">
                <LoaderCircle size={16} className="spin" />
                読み込み中…
              </p>
            )}
            {details.isFetchNextPageError && (
              <p className="form-error" role="alert">
                続きのタスクを読み込めませんでした。もう一度お試しください。
              </p>
            )}
            {hasNextPage ? (
              <div ref={sentinel} className="completed-history-more">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void fetchNextPage()}
                  disabled={isFetching}
                >
                  {details.isFetchNextPageError
                    ? "続きを再読み込み"
                    : `さらに${TASK_SUMMARY_PAGE_SIZE}件を表示`}
                </Button>
              </div>
            ) : tasks.length > 0 && !isFetching ? (
              <p className="completed-history-end">
                すべて表示しました（{tasks.length}件）
              </p>
            ) : null}
          </>
        )}
      </section>
    </Modal>
  );
}
