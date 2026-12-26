import { useInfiniteQuery } from "@tanstack/react-query";
import {
  COMPLETED_HISTORY_PAGE_SIZE,
  retentionLabel,
  retentionNotice,
  type Snapshot,
  type Task,
} from "@taskroom/shared";
import {
  Archive,
  ChevronRight,
  CircleCheck,
  LoaderCircle,
  Search,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { Avatar, Button, ProjectBadge } from "./common";

type Cursor = { completedAt: string; id: string };

export default function CompletedTaskHistory({
  snapshot,
  projectId,
  mine,
  online,
  onOpen,
}: {
  snapshot: Snapshot;
  projectId: string | null;
  mine: boolean;
  online: boolean;
  onOpen: (task: Task) => void;
}) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const scrollRoot = useRef<HTMLElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const history = useInfiniteQuery({
    queryKey: [
      "completed-history",
      snapshot.user.id,
      snapshot.projects
        .map((p) => p.id)
        .sort()
        .join(","),
      projectId,
      mine,
      query,
    ],
    initialPageParam: null as Cursor | null,
    queryFn: ({ pageParam, signal }) =>
      api.tasks.history(
        {
          ...(projectId ? { projectId } : {}),
          mine,
          ...(query ? { query } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: online,
    retry: false,
    staleTime: 10000,
    gcTime: 60000,
  });
  const { fetchNextPage, hasNextPage, isFetching, isError } = history;
  const count = (
    projectId
      ? snapshot.taskSummaries?.projects[projectId]
      : snapshot.taskSummaries
  )?.[mine ? "mine" : "all"].completed;
  const previousCount = useRef(count);
  const { refetch } = history;
  useEffect(() => {
    const changed = previousCount.current !== count;
    previousCount.current = count;
    if (changed && online) void refetch({ cancelRefetch: false });
  }, [count, online, refetch]);
  useEffect(() => {
    if (
      !online ||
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
  }, [online, hasNextPage, isFetching, isError, fetchNextPage]);
  const tasks = Array.from(
    new Map(
      (history.data?.pages.flatMap((page) => page.tasks) ?? []).map((task) => [
        task.id,
        task,
      ]),
    ).values(),
  );
  const accessError = isError && !history.isFetchNextPageError;
  return (
    <section className="completed-history" aria-label="過去のタスク">
      <div className="completed-history-header">
        <Archive size={17} />
        <h2>過去のタスク</h2>
        <small className="completed-history-retention">
          {retentionLabel(snapshot.plan)}
        </small>
      </div>
      <div className="completed-history-notice">
        {retentionNotice(snapshot.plan)}
      </div>
      <div className="completed-history-body">
        <form
          className="completed-history-search"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(search.trim());
            if (scrollRoot.current) scrollRoot.current.scrollTop = 0;
          }}
        >
          <label className="search-box">
            <Search size={15} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="完了履歴を検索…"
              aria-label="完了履歴を検索"
              maxLength={100}
              disabled={!online}
            />
          </label>
          <Button type="submit" variant="outline" size="sm" disabled={!online}>
            検索
          </Button>
          <span>{COMPLETED_HISTORY_PAGE_SIZE}件ずつ表示</span>
        </form>
        <section
          className="completed-history-scroll"
          ref={scrollRoot}
          aria-label="完了履歴の一覧"
          aria-busy={isFetching}
        >
          {!online ? (
            <p className="completed-history-empty">
              過去の履歴はオンラインで確認できます。
            </p>
          ) : accessError ? (
            <div className="completed-history-empty" role="alert">
              <p>履歴を読み込めませんでした。{errorMessage(history.error)}</p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void history.refetch()}
              >
                再読み込み
              </Button>
            </div>
          ) : (
            <>
              {tasks.map((task) => (
                <button
                  type="button"
                  className="completed-history-item"
                  key={task.id}
                  onClick={() => onOpen(task)}
                  aria-label={`${task.title}の詳細を開く`}
                >
                  <CircleCheck size={17} className="completed-history-check" />
                  <span className="completed-history-task">
                    <strong>{task.title}</strong>
                    <span>
                      <ProjectBadge
                        project={snapshot.projects.find(
                          (p) => p.id === task.projectId,
                        )}
                      />
                      <time dateTime={task.completedAt ?? task.updatedAt}>
                        {new Date(
                          task.completedAt ?? task.updatedAt,
                        ).toLocaleString("ja-JP", {
                          timeZone: "Asia/Tokyo",
                          year: "numeric",
                          month: "numeric",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}{" "}
                        完了
                      </time>
                    </span>
                  </span>
                  <Avatar
                    person={snapshot.people.find(
                      (p) => p.id === task.assigneeId,
                    )}
                  />
                  <ChevronRight size={15} />
                </button>
              ))}
              {!tasks.length && !isFetching && (
                <p className="completed-history-empty">
                  {query
                    ? "検索に一致する完了タスクはありません。"
                    : "完了したタスクはまだありません。"}
                </p>
              )}
              {isFetching && (
                <p className="completed-history-loading" role="status">
                  <LoaderCircle size={16} className="spin" />
                  読み込み中…
                </p>
              )}
              {history.isFetchNextPageError && (
                <p className="form-error" role="alert">
                  続きの履歴を読み込めませんでした。もう一度お試しください。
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
                    {history.isFetchNextPageError
                      ? "続きを再読み込み"
                      : "さらに50件を表示"}
                  </Button>
                </div>
              ) : tasks.length > 0 && !isFetching ? (
                <p className="completed-history-end">
                  すべての完了履歴を表示しました（{tasks.length}件）
                </p>
              ) : null}
            </>
          )}
        </section>
      </div>
    </section>
  );
}
