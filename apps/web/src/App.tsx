import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Attachment,
  authConfigSchema,
  DEFAULT_LAYOUT,
  type FriendCandidate,
  filterTasks,
  isTaskVisible,
  MAX_VIEWS,
  type Message,
  planLimitErrorData,
  type Snapshot,
  STATUS_LABELS,
  type Status,
  type SummaryCard,
  type Task,
  type TaskFields,
  taskStartFromFilter,
  type ViewConfig,
  viewForScope,
  viewLimit,
  viewSelections,
} from "@taskroom/shared";
import {
  Archive,
  ArrowDownUp,
  ArrowRight,
  Bell,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  FolderClosed,
  Home,
  Inbox,
  LayoutDashboard,
  LoaderCircle,
  Menu,
  MessageSquare,
  NotebookPen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Settings2,
  SlidersHorizontal,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import AccountDeletionDialog from "./components/AccountDeletionDialog";
import { AuthPanel } from "./components/AuthPanel";
import CalendarDayDialog from "./components/CalendarDayDialog";
import Chat from "./components/Chat";
import ChatProjects from "./components/ChatProjects";
import CompletedTaskHistory from "./components/CompletedTaskHistory";
import {
  Avatar,
  Button,
  frontModal,
  Modal,
  ProjectDot,
  WorkspaceSprout,
} from "./components/common";
import { FriendPrompt } from "./components/FriendPrompt";
import { FriendsDialog, InvitationNotice } from "./components/FriendsDialog";
import Notes from "./components/Notes";
import PlanLimitPrompt, { type PlanPrompt } from "./components/PlanLimitPrompt";
import ProfileSettings from "./components/ProfileSettings";
import ProjectDialog from "./components/ProjectDialog";
import RecurringTaskManager from "./components/RecurringTaskManager";
import SettingsDialog from "./components/SettingsDialog";
import SourceDialog from "./components/SourceDialog";
import TaskDialog from "./components/TaskDialog";
import TaskOverview from "./components/TaskOverview";
import TaskSummaryDetails from "./components/TaskSummaryDetails";
import ViewDialog from "./components/ViewDialog";
import ViewGrid, { HALTED_MESSAGE } from "./components/ViewGrid";
import { VIEW_ICONS, VIEW_LABELS, ViewPanel } from "./components/Views";
import {
  type WelcomeCloseReason,
  WelcomeGuide,
} from "./components/WelcomeGuide";
import { api, errorMessage, unauthorized } from "./lib/api";
import { clearCache } from "./lib/cache";
import type { LayoutUpdate } from "./lib/layout-writes";
import { setLoginScreenVisible } from "./lib/login-screen";
import { onPlanLimit } from "./lib/plan-limit";
import { clearRecentEmojis } from "./lib/recent-emojis";
import { useLayoutEditor } from "./lib/use-layout-editor";
import {
  forgetGuideRequest,
  markWelcomeSeen,
  rememberGuideRequest,
  shouldOpenWelcome,
} from "./lib/welcome-guide";
import { useWorkspace } from "./lib/workspace";

export default function App() {
  const [passwordResetToken, setPasswordResetToken] = useState(() =>
    location.pathname === "/reset-password"
      ? new URLSearchParams(location.hash.slice(1)).get("token")
      : null,
  );
  const [newStatus, setNewStatus] = useState<Status>("todo");
  const [summaryCard, setSummaryCard] = useState<SummaryCard | null>(null);
  const [calendarDay, setCalendarDay] = useState<{
    date: string;
    view: ViewConfig;
  } | null>(null);
  const [newDueDate, setNewDueDate] = useState<string | undefined>();
  const [newProjectId, setNewProjectId] = useState<string | undefined>();
  const [newCategoryIds, setNewCategoryIds] = useState<string[]>([]);
  const [sourcePreviewId, setSourcePreviewId] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const update = () => setNow(new Date());
    const timer = window.setInterval(update, 30000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  const workspace = useWorkspace();
  const pendingTaskChanges = useRef(new Map<string, Promise<unknown>>());
  const layoutEditor = useLayoutEditor(workspace.data, workspace.refresh);
  const snapshot = layoutEditor.snapshot;
  const showingLogin = !snapshot || Boolean(passwordResetToken);
  // 描画の前に反映し、ログイン画面の最初のフレームに更新案内が映らないようにする。
  useLayoutEffect(() => {
    setLoginScreenVisible(showingLogin);
    return () => setLoginScreenVisible(false);
  }, [showingLogin]);
  const queryClient = useQueryClient();
  const { setTheme } = useTheme();
  const [selectedProject, setSelectedProject] = useState<string | null>(
    new URLSearchParams(location.search).get("project"),
  );
  const [homeChatProjectId, setHomeChatProjectId] = useState<string | null>(
    null,
  );
  const [chatMessageTarget, setChatMessageTarget] = useState<{
    projectId: string;
    messageId: string;
  } | null>(() => {
    const params = new URLSearchParams(location.search);
    const projectId = params.get("project"),
      messageId = params.get("message");
    return projectId && messageId ? { projectId, messageId } : null;
  });
  const [section, setSection] = useState<"home" | "mine">("home"),
    [tab, setTab] = useState<"tasks" | "chat" | "history" | "notes">(() => {
      const value = new URLSearchParams(location.search).get("tab");
      return value === "chat" || value === "history" || value === "notes"
        ? value
        : "tasks";
    });
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState("all"),
    [filterOpen, setFilterOpen] = useState(false),
    [sidebarOpen, setSidebarOpen] = useState(false),
    [sortPriority, setSortPriority] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(
      new URLSearchParams(location.search).get("task"),
    ),
    [newTask, setNewTask] = useState(false),
    [sourceDetails, setSourceDetails] = useState<{
      message: Message;
      attachments: Attachment[];
    } | null>(null);
  const source = sourceDetails?.message;
  const [openedDetail, setOpenedDetail] = useState<{
    userId: string;
    task: Task;
    attachments: Attachment[];
  } | null>(null);
  const [projectDialog, setProjectDialog] = useState<string | null>(null),
    [viewDialog, setViewDialog] = useState<ViewConfig | null>(null),
    [addMenu, setAddMenu] = useState(false),
    [notificationsOpen, setNotificationsOpen] = useState(false),
    [settingsOpen, setSettingsOpen] = useState(
      () =>
        new URLSearchParams(location.search).get("settings") ===
        "google-calendar",
    ),
    [accountDeletionOpen, setAccountDeletionOpen] = useState(
      () =>
        new URLSearchParams(location.search).get("settings") ===
        "account-deletion",
    ),
    [profileOpen, setProfileOpen] = useState(false),
    [profileFromSettings, setProfileFromSettings] = useState(false),
    [recurringOpen, setRecurringOpen] = useState(false);
  // Counts up each time a limit prompt opens the plan screen, so settings that
  // are already open move there too. 0: settings open at their index.
  const [planRequest, setPlanRequest] = useState(0);
  const [planPrompt, setPlanPrompt] = useState<PlanPrompt | null>(null);
  useEffect(
    () =>
      onPlanLimit(({ upgrade, reason }) => {
        if (reason || upgrade !== "none") showPlanPrompt(upgrade, reason);
      }),
    [],
  );
  const [friendsOpen, setFriendsOpen] = useState(false),
    [friendPrompt, setFriendPrompt] = useState<{
      userId: string;
      candidate: FriendCandidate;
    } | null>(null);
  function showPlanPrompt(upgrade: PlanPrompt["upgrade"], reason?: string) {
    setPlanPrompt({
      upgrade,
      reason,
      container: frontModal() ?? document.body,
    });
  }
  const friendsAccount = useRef(snapshot?.user.id);
  useEffect(() => {
    if (friendsAccount.current !== snapshot?.user.id) {
      friendsAccount.current = snapshot?.user.id;
      setFriendsOpen(false);
      setFriendPrompt(null);
    }
  }, [snapshot?.user.id]);
  const [busy, setBusy] = useState(false),
    [config, setConfig] = useState<{
      local: boolean;
      googleReady: boolean;
      appleReady?: boolean;
      emailReady: boolean;
      turnstileSiteKey?: string | null;
    } | null>(null);
  const [invitation, setInvitation] = useState(() => {
    const token = location.hash.startsWith("#invite=")
      ? location.hash.slice(8)
      : (sessionStorage.getItem("taskroom-invite") ?? "");
    if (token) sessionStorage.setItem("taskroom-invite", token);
    return token;
  });
  // Why a plan limit refused the invitation, shown in its dialog.
  const [invitationRefusal, setInvitationRefusal] = useState("");
  const invitationBody = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onHashChange = () => {
      if (!location.hash.startsWith("#invite=")) return;
      const token = location.hash.slice(8);
      if (!token) return;
      sessionStorage.setItem("taskroom-invite", token);
      setInvitationRefusal("");
      setInvitation(token);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  useEffect(() => {
    void fetch("/api/config")
      .then((r) => r.json())
      .then((data) => setConfig(authConfigSchema.parse(data)))
      .catch(() => setConfig(null));
  }, []);
  useEffect(() => {
    if (snapshot) setTheme(snapshot.layout.theme);
  }, [snapshot?.layout.theme, setTheme]);
  useEffect(() => {
    if (
      snapshot &&
      selectedProject &&
      !snapshot.projects.some((p) => p.id === selectedProject)
    ) {
      setSelectedProject(null);
      setTab("tasks");
      setSummaryCard(null);
      if (projectDialog === selectedProject) setProjectDialog(null);
      const url = new URL(location.href);
      url.searchParams.delete("project");
      url.searchParams.delete("tab");
      history.replaceState({}, "", url);
    }
  }, [snapshot, selectedProject, projectDialog]);
  useEffect(() => {
    if (!snapshot || !accountDeletionOpen) return;
    const url = new URL(location.href);
    if (url.searchParams.get("settings") === "account-deletion") {
      url.searchParams.delete("settings");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, [snapshot, accountDeletionOpen]);
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        document.getElementById("workspace-search")?.focus();
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, []);
  const disabled = !workspace.online || workspace.isError || busy;
  // The welcome guide opens once per signed-in person and page load, on live
  // data only, judged against the URL the page was opened with (deep links
  // win). /?guide=welcome (the help page's link) opens it on request, also
  // after signing in with Google or Apple (kept in sessionStorage).
  const initialHref = useRef(location.href).current;
  const [guideRequested] = useState(() =>
    rememberGuideRequest(location.href, sessionStorage),
  );
  const welcomeCheckedFor = useRef<string | null>(null);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const liveData = workspace.online && !workspace.isError;
  useEffect(() => {
    if (!snapshot || passwordResetToken || !liveData) return;
    if (welcomeCheckedFor.current === snapshot.user.id) return;
    welcomeCheckedFor.current = snapshot.user.id;
    if (guideRequested) {
      forgetGuideRequest(sessionStorage);
      // Only drop guide from the URL as it is now: other effects may already
      // have removed parameters the page was opened with.
      const url = new URL(location.href);
      if (url.searchParams.has("guide")) {
        url.searchParams.delete("guide");
        history.replaceState(
          history.state,
          "",
          url.pathname + url.search + url.hash,
        );
      }
      setWelcomeOpen(true);
      return;
    }
    if (
      shouldOpenWelcome({
        snapshot,
        online: workspace.online,
        fromCache: workspace.isError,
        href: initialHref,
        pendingInvite: Boolean(invitation),
      })
    )
      setWelcomeOpen(true);
  }, [
    snapshot,
    passwordResetToken,
    liveData,
    initialHref,
    guideRequested,
    invitation,
    workspace.online,
    workspace.isError,
  ]);
  function closeWelcome(reason: WelcomeCloseReason) {
    setWelcomeOpen(false);
    if (snapshot?.guides?.welcome === false) {
      queryClient.setQueryData<Snapshot | null>(["workspace"], (data) =>
        data ? markWelcomeSeen(data) : data,
      );
      // A lost request only means the guide may open again on a later load.
      void api.guide
        .dismiss({ guide: "welcome", platform: "web" })
        .catch(() => {});
    }
    if (reason === "create") setProjectDialog("new");
  }
  const readable = workspace.online && !workspace.isError;
  const summaryQuery = useQuery({
    queryKey: [
      "task-summary",
      snapshot?.user.id,
      selectedProject,
      section,
      now.toISOString(),
    ],
    queryFn: ({ signal }) =>
      api.tasks.summary(
        {
          ...(selectedProject ? { projectId: selectedProject } : {}),
          mine: section === "mine",
          at: now.toISOString(),
        },
        { signal },
      ),
    enabled:
      !!snapshot &&
      readable &&
      (!selectedProject ||
        snapshot.projects.some((p) => p.id === selectedProject)),
    retry: false,
    staleTime: 30000,
    gcTime: 60000,
  });
  const taskDetails = useQuery({
    queryKey: ["task-detail", snapshot?.user.id, taskId],
    queryFn: async ({ signal }) => {
      const pending = taskId
        ? pendingTaskChanges.current.get(taskId)
        : undefined;
      // A calendar drop appears immediately; its write may still be in flight.
      // changeTask reports any write failure, then this reads the current data.
      if (pending) await Promise.allSettled([pending]);
      return api.tasks.get({ id: taskId as string }, { signal });
    },
    enabled: !!snapshot && !!taskId && readable,
    retry: false,
    staleTime: 0,
    gcTime: 60000,
  });
  const detailUserId = snapshot?.user.id;
  useEffect(() => {
    if (
      detailUserId &&
      taskId &&
      taskDetails.isSuccess &&
      taskDetails.isFetchedAfterMount
    )
      setOpenedDetail({ userId: detailUserId, ...taskDetails.data });
  }, [
    detailUserId,
    taskId,
    taskDetails.data,
    taskDetails.isSuccess,
    taskDetails.isFetchedAfterMount,
  ]);
  const project = snapshot?.projects.find((p) => p.id === selectedProject);
  const chatProject =
    project ?? snapshot?.projects.find((p) => p.id === homeChatProjectId);
  const chatUnread = project
    ? tab === "chat"
      ? 0
      : (snapshot?.chatStates?.[project.id]?.unread ?? 0)
    : (snapshot?.projects.reduce(
        (count, p) => count + (snapshot.chatStates?.[p.id]?.unread ?? 0),
        0,
      ) ?? 0);
  const unread = snapshot?.notifications.filter((n) => !n.readAt).length ?? 0;
  async function refresh() {
    await workspace.refresh();
  }
  function selectProject(id: string | null) {
    setCalendarDay(null);
    setHomeChatProjectId(null);
    setSummaryCard(null);
    setSelectedProject(id);
    setSection("home");
    setTab("tasks");
    setQuery("");
    setSidebarOpen(false);
    history.replaceState(
      null,
      "",
      id ? `/?project=${encodeURIComponent(id)}` : "/",
    );
  }
  function selectChatProject(id: string) {
    setChatMessageTarget(null);
    if (selectedProject) {
      setSelectedProject(id);
      history.replaceState(
        null,
        "",
        `/?project=${encodeURIComponent(id)}&tab=chat`,
      );
    } else setHomeChatProjectId(id);
  }
  // `view` as shown, so with the page's own project if there is one.
  function addTaskFrom(view: ViewConfig, status: Status, date?: string) {
    const selected = viewSelections(view);
    const start = taskStartFromFilter(
      selected.categoryIds,
      selected.projectIds,
      snapshot?.projects ?? [],
      snapshot?.categories ?? [],
    );
    setNewDueDate(date);
    setNewProjectId(start.projectId);
    setNewCategoryIds(start.categoryIds);
    setNewStatus(status);
    setNewTask(true);
    setTaskId(null);
    setSourceDetails(null);
  }
  function closeTask() {
    setNewDueDate(undefined);
    setNewProjectId(undefined);
    setNewCategoryIds([]);
    setOpenedDetail(null);
    setTaskId(null);
    setNewTask(false);
    setSourceDetails(null);
    const url = new URL(location.href);
    url.searchParams.delete("task");
    history.replaceState(null, "", url.pathname + url.search);
  }
  function openTaskId(id: string) {
    setOpenedDetail(null);
    setTaskId(id);
    setNewTask(false);
    setSourceDetails(null);
    const url = new URL(location.href);
    url.searchParams.set("task", id);
    history.replaceState(null, "", url.pathname + url.search);
  }
  function openTask(task: Task) {
    openTaskId(task.id);
  }
  async function changeTask(
    task: Task,
    fields: Partial<TaskFields>,
  ): Promise<boolean> {
    if (Object.keys(fields).length === 1 && fields.status)
      return changeStatus(task, fields.status);
    if (disabled || !snapshot || pendingTaskChanges.current.has(task.id))
      return false;
    let write: Promise<unknown> | undefined;
    try {
      write = api.tasks.update({
        id: task.id,
        version: task.version,
        title: task.title,
        description: task.description,
        status: task.status,
        priority: task.priority,
        assigneeId: task.assigneeId,
        startDate: task.startDate ?? null,
        startAt: task.startAt ?? null,
        dueDate: task.dueDate,
        dueAt: task.dueAt,
        attachmentIds: snapshot.attachments
          .filter((a) => a.targetType === "task" && a.targetId === task.id)
          .map((a) => a.id),
        ...fields,
        operationId: crypto.randomUUID(),
      });
      pendingTaskChanges.current.set(task.id, write);
      await write;
      await refresh();
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      await refresh();
      return false;
    } finally {
      if (pendingTaskChanges.current.get(task.id) === write)
        pendingTaskChanges.current.delete(task.id);
    }
  }
  async function changeStatus(task: Task, status: Status): Promise<boolean> {
    if (disabled || !snapshot || pendingTaskChanges.current.has(task.id))
      return false;
    const write = api.tasks.setStatus({
      id: task.id,
      version: task.version,
      status,
      operationId: crypto.randomUUID(),
    });
    pendingTaskChanges.current.set(task.id, write);
    try {
      await write;
      await refresh();
      return true;
    } catch (cause) {
      toast.error(errorMessage(cause));
      await refresh();
      return false;
    } finally {
      if (pendingTaskChanges.current.get(task.id) === write)
        pendingTaskChanges.current.delete(task.id);
    }
  }
  async function saveLayout(layout: LayoutUpdate) {
    if (disabled || !snapshot?.workspace)
      throw new Error("オンラインで設定を変更してください");
    await layoutEditor.save(layout);
  }
  function closeSettings() {
    setSettingsOpen(false);
    setPlanRequest(0);
  }
  function openProfile(fromSettings = false) {
    setProfileFromSettings(fromSettings);
    setProfileOpen(true);
    closeSettings();
    setSidebarOpen(false);
  }
  function signOutRequest() {
    return fetch(snapshot?.local ? "/api/dev/session" : "/api/auth/sign-out", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(snapshot?.local ? { userId: "logged-out" } : {}),
    });
  }
  async function leaveSession() {
    await queryClient.cancelQueries();
    await clearCache();
    queryClient.clear();
    const channel = new BroadcastChannel("taskroom-session");
    channel.postMessage("logout");
    channel.close();
    location.href = "/";
  }
  // The server already removed every session, so a failed sign-out is harmless.
  // Cleanup is best effort: whatever fails, the page must still leave.
  async function afterAccountDeletion() {
    if (snapshot) clearRecentEmojis(snapshot.user.id);
    try {
      await signOutRequest().catch(() => undefined);
      await leaveSession();
    } finally {
      location.href = "/";
    }
  }
  async function logout() {
    setBusy(true);
    try {
      const response = await signOutRequest();
      if (!response.ok) throw new Error("ログアウトできませんでした");
      await leaveSession();
    } catch (err) {
      toast.error(errorMessage(err));
      setBusy(false);
    }
  }
  async function preview() {
    await fetch("/api/dev/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "demo-owner" }),
    });
    location.reload();
  }
  const resettingPassword = Boolean(passwordResetToken);
  if (!snapshot || resettingPassword) {
    if (
      !resettingPassword &&
      ((workspace.isPending && workspace.online && !workspace.error) ||
        !workspace.cacheLoaded)
    )
      return (
        <div className="loading-screen">
          <img src="/kotoseto-icon.svg" alt="コトセト" />
          <LoaderCircle size={22} className="spin" />
          <p>ワークスペースを準備しています</p>
        </div>
      );
    const auth =
      workspace.online &&
      (resettingPassword ||
        unauthorized(workspace.error) ||
        workspace.data === null);
    return (
      <div className="login-screen">
        <div className="login-card">
          <WorkspaceSprout />
          <img src="/kotoseto-icon.svg" alt="" />
          <span className="brand-name">コトセト</span>
          <h1>
            {auth
              ? "チームの仕事を、\nひとつの場所に。"
              : workspace.online
                ? "接続を確認しています"
                : "オフラインです"}
          </h1>
          <p>
            {auth
              ? "タスク、スケジュール、会話。\nいつものアカウントではじめましょう。"
              : workspace.online
                ? "サーバーに接続できませんでした。少し待ってから再試行してください。"
                : "この端末に有効なタスクの保存データがありません。インターネットに接続してください。"}
          </p>
          {auth ? (
            <>
              <AuthPanel
                googleReady={Boolean(config?.googleReady)}
                appleReady={Boolean(config?.appleReady)}
                emailReady={Boolean(config?.emailReady)}
                turnstileSiteKey={config?.turnstileSiteKey}
                resetToken={passwordResetToken}
                refresh={async () => {
                  setPasswordResetToken(null);
                  await refresh();
                }}
              />
              {config?.local && (
                <Button variant="outline" onClick={() => void preview()}>
                  ローカルプレビューを開く
                </Button>
              )}
            </>
          ) : (
            <Button className="primary-button" onClick={() => void refresh()}>
              <RefreshCw size={15} />
              再接続
            </Button>
          )}
        </div>
        <span className="login-footer">やることが整う。毎日が進む。</span>
      </div>
    );
  }
  const scopedTasks = snapshot.tasks.filter(
    (t) =>
      (!selectedProject || t.projectId === selectedProject) &&
      (section !== "mine" || t.assigneeId === snapshot.user.id),
  );
  const visibleTasks = scopedTasks.filter((task) =>
    isTaskVisible(task, snapshot.layout.completedTaskVisibility, now),
  );
  // A cached detail can predate board/calendar edits. Wait for a fresh read on
  // each opening; later background reads still preserve the open form's input.
  const retainedDetail =
    openedDetail?.userId === snapshot.user.id && openedDetail.task.id === taskId
      ? openedDetail
      : undefined;
  const detail =
    taskDetails.isSuccess && taskDetails.isFetchedAfterMount
      ? taskDetails.data
      : retainedDetail;
  const candidateTask = taskId
    ? readable
      ? detail?.task
      : (snapshot.tasks.find((t) => t.id === taskId) ?? retainedDetail?.task)
    : undefined;
  const task =
    candidateTask &&
    snapshot.projects.some((p) => p.id === candidateTask.projectId)
      ? candidateTask
      : undefined;
  const fallbackSummary = selectedProject
    ? snapshot.taskSummaries?.projects[selectedProject]?.[
        section === "mine" ? "mine" : "all"
      ]
    : snapshot.taskSummaries?.[section === "mine" ? "mine" : "all"];
  const title =
    project?.name ?? (section === "mine" ? "自分のタスク" : "ワークスペース");
  return (
    <div className="app-shell">
      {sidebarOpen && (
        <button
          type="button"
          className="sidebar-overlay"
          aria-label="メニューを閉じる"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <img src="/kotoseto-icon.svg" alt="" />
          <span className="brand-name">コトセト</span>
          <button
            type="button"
            className="icon-button sidebar-close"
            aria-label="メニューを閉じる"
            onClick={() => setSidebarOpen(false)}
          >
            <X size={17} />
          </button>
        </div>
        <button
          type="button"
          className="workspace-switch"
          onClick={() => setSettingsOpen(true)}
        >
          <span className="workspace-icon">C</span>
          <span>
            {snapshot.workspace?.name ?? "ワークスペース"}
            <small>チームスペース</small>
          </span>
          <ChevronDown size={14} />
        </button>
        <nav className="primary-nav" aria-label="メインメニュー">
          <button
            type="button"
            className={!selectedProject && section === "home" ? "active" : ""}
            aria-current={
              !selectedProject && section === "home" ? "page" : undefined
            }
            onClick={() => selectProject(null)}
          >
            <LayoutDashboard size={17} />
            ホーム
          </button>
          <button
            type="button"
            className={!selectedProject && section === "mine" ? "active" : ""}
            aria-current={
              !selectedProject && section === "mine" ? "page" : undefined
            }
            onClick={() => {
              selectProject(null);
              setSection("mine");
            }}
          >
            <CircleCheck size={17} />
            自分のタスク
            <span className="nav-count">
              {snapshot.taskSummaries
                ? snapshot.taskSummaries.mine.all -
                  snapshot.taskSummaries.mine.completed
                : snapshot.tasks.filter(
                    (t) =>
                      t.assigneeId === snapshot.user.id && t.status !== "done",
                  ).length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setNotificationsOpen(true);
              setSidebarOpen(false);
            }}
          >
            <Inbox size={17} />
            通知
            {unread > 0 && <span className="notification-count">{unread}</span>}
          </button>
        </nav>
        <div className="sidebar-section-heading">
          <span>プロジェクト</span>
          <button
            type="button"
            className="icon-button"
            aria-label="プロジェクトを追加"
            onClick={() => setProjectDialog("new")}
            disabled={disabled || !snapshot.workspace}
          >
            <Plus size={15} />
          </button>
        </div>
        <nav className="project-nav" aria-label="プロジェクト">
          {snapshot.projects.map((p) => (
            <button
              type="button"
              className={selectedProject === p.id ? "active" : ""}
              aria-current={selectedProject === p.id ? "page" : undefined}
              key={p.id}
              onClick={() => selectProject(p.id)}
            >
              <ProjectDot color={p.color} emoji={p.emoji} />
              <span>{p.name}</span>
              <small>
                {snapshot.taskSummaries?.projects[p.id]
                  ? snapshot.taskSummaries.projects[p.id].all.all -
                    snapshot.taskSummaries.projects[p.id].all.completed
                  : snapshot.tasks.filter(
                      (t) => t.projectId === p.id && t.status !== "done",
                    ).length}
              </small>
            </button>
          ))}
        </nav>
        <div className="sidebar-note">
          <WorkspaceSprout />
          <p>
            小さな一歩を、
            <br />
            チームの前進に。
          </p>
        </div>
        <div className="sidebar-footer">
          <button
            type="button"
            className="settings-link"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={16} />
            設定
          </button>
          <button
            type="button"
            className="profile profile-link"
            aria-label="自分のプロフィールを開く"
            onClick={() => openProfile()}
          >
            <Avatar person={snapshot.user} />
            <div>
              <strong>{snapshot.user.name}</strong>
              <small>
                {snapshot.local ? "ローカルプレビュー" : "チームメンバー"}
              </small>
            </div>
            <ChevronRight size={16} aria-hidden />
          </button>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <button
            type="button"
            className="icon-button mobile-menu"
            aria-label="メニューを開く"
            onClick={() => setSidebarOpen(true)}
          >
            <Menu size={20} />
          </button>
          <div className="breadcrumbs">
            <Home size={14} />
            <span>チームスペース</span>
            <ChevronRight size={12} />
            <span>{title}</span>
          </div>
          <div
            className={`sync-state ${!workspace.online || workspace.isError ? "is-offline" : ""}`}
            title={`最終同期：${new Date(snapshot.serverTime).toLocaleString("ja-JP")}`}
          >
            <span />
            {!workspace.online
              ? "オフライン"
              : workspace.isError
                ? "再接続待ち"
                : workspace.isFetching
                  ? "同期中…"
                  : "同期済み"}
          </div>
          <button
            type="button"
            className="icon-button notification-button"
            aria-label={`通知 ${unread}件`}
            onClick={() => setNotificationsOpen(true)}
          >
            <Bell size={18} />
            {unread > 0 && <i />}
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="設定を開く"
            title="設定"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={19} />
          </button>
        </header>
        <div
          className={`page-content ${tab === "chat" ? "chat-page-content" : ""}`}
        >
          {(!workspace.online || workspace.isError) && (
            <div className="offline-banner">
              <WifiOff size={16} />
              <span>
                {!workspace.online
                  ? "保存済みのタスクを表示しています。編集は再接続後にできます。"
                  : "接続が不安定です。更新を一時停止しています。"}
              </span>
              <small>
                最終同期{" "}
                {new Date(snapshot.serverTime).toLocaleTimeString("ja-JP", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </small>
            </div>
          )}
          {snapshot.truncated && tab !== "chat" && (
            <div className="notice-banner">
              表示上限に達しています。チャットは「以前のメッセージを表示」で続きを確認できます。
            </div>
          )}
          <div className="workspace-overview">
            {readable && (
              <InvitationNotice
                userId={snapshot.user.id}
                serverTime={snapshot.serverTime}
                onOpen={() => setFriendsOpen(true)}
              />
            )}
            {tab !== "chat" && (
              <div className="page-heading">
                <div>
                  <div className="eyebrow">
                    {project
                      ? "プロジェクト"
                      : section === "mine"
                        ? "自分のタスク"
                        : "チームスペース"}
                    <span />
                    {new Intl.DateTimeFormat("ja-JP", {
                      month: "long",
                      day: "numeric",
                      weekday: "short",
                      timeZone: "Asia/Tokyo",
                    }).format(new Date())}
                  </div>
                  <h1>
                    {project ? (
                      <span
                        className="project-heading-icon"
                        style={{
                          backgroundColor: `${project.color}18`,
                          color: project.color,
                        }}
                      >
                        {project.emoji ? (
                          <span className="project-emoji">{project.emoji}</span>
                        ) : (
                          <FolderClosed size={25} />
                        )}
                      </span>
                    ) : (
                      <span className="project-heading-icon">
                        {section === "mine" ? (
                          <CircleCheck size={25} />
                        ) : (
                          <LayoutDashboard size={25} />
                        )}
                      </span>
                    )}
                    {title}
                  </h1>
                  {project?.description && <p>{project.description}</p>}
                </div>
                <div className="heading-actions">
                  <button
                    type="button"
                    className="profile-avatar-button"
                    aria-label="プロフィールを開く"
                    title="プロフィール"
                    onClick={() => openProfile()}
                  >
                    <Avatar person={snapshot.user} />
                  </button>
                  {project && (
                    <Button
                      variant="outline"
                      onClick={() => setProjectDialog(project.id)}
                      disabled={disabled}
                    >
                      <Settings2 size={14} />
                      プロジェクトの設定
                    </Button>
                  )}
                  <Button
                    className="primary-button"
                    onClick={() => {
                      setNewDueDate(undefined);
                      setNewProjectId(undefined);
                      setNewCategoryIds([]);
                      setNewStatus("todo");
                      setNewTask(true);
                      setTaskId(null);
                      setSourceDetails(null);
                    }}
                    disabled={disabled || !snapshot.projects.length}
                  >
                    <Plus size={16} />
                    タスクを追加
                  </Button>
                </div>
              </div>
            )}
            {tab !== "chat" && (
              <TaskOverview
                tasks={scopedTasks}
                serverSummary={summaryQuery.data ?? fallbackSummary}
                summaryError={summaryQuery.isError && readable}
                onRetrySummary={() => void summaryQuery.refetch()}
                cards={snapshot.layout.summaryCards}
                plan={snapshot.plan}
                disabled={disabled || !snapshot.workspace}
                onSelect={setSummaryCard}
                onSave={(summaryCards) =>
                  saveLayout({ ...snapshot.layout, summaryCards })
                }
              />
            )}
            <div className="content-tabs">
              <button
                type="button"
                className={tab === "tasks" ? "active" : ""}
                aria-pressed={tab === "tasks"}
                onClick={() => setTab("tasks")}
              >
                <LayoutDashboard size={15} />
                タスクビュー
              </button>
              {section === "home" && (
                <button
                  type="button"
                  className={tab === "chat" ? "active" : ""}
                  aria-pressed={tab === "chat"}
                  aria-label={
                    chatUnread > 0
                      ? `チャット（未読${chatUnread}件）`
                      : "チャット"
                  }
                  onClick={() => setTab("chat")}
                >
                  <MessageSquare size={15} />
                  チャット
                  {chatUnread > 0 && (
                    <span className="count" aria-hidden="true">
                      {chatUnread}
                    </span>
                  )}
                </button>
              )}
              {!!snapshot.projects.length && (
                <button
                  type="button"
                  className={tab === "history" ? "active" : ""}
                  aria-pressed={tab === "history"}
                  onClick={() => setTab("history")}
                >
                  <Archive size={15} />
                  過去のタスク
                </button>
              )}
              <button
                type="button"
                className={tab === "notes" ? "active" : ""}
                aria-pressed={tab === "notes"}
                onClick={() => setTab("notes")}
              >
                <NotebookPen size={15} />
                メモ
              </button>
              <span className="tab-spacer" />
              {tab === "tasks" && (
                <span className="personal-layout-label">
                  あなただけのレイアウト
                </span>
              )}
            </div>
          </div>
          {tab === "notes" ? (
            <Notes
              key={snapshot.user.id}
              snapshot={snapshot}
              projectId={selectedProject ?? undefined}
              online={readable}
              disabled={disabled}
              onOpenTask={openTask}
              onRefresh={refresh}
            />
          ) : tab === "history" && snapshot.projects.length > 0 ? (
            <CompletedTaskHistory
              key={`${snapshot.user.id}:${selectedProject ?? "all"}:${section}`}
              snapshot={snapshot}
              projectId={selectedProject}
              mine={section === "mine"}
              online={readable}
              onOpen={openTask}
            />
          ) : tab === "chat" ? (
            <div
              className={`chat-workspace ${chatProject ? "has-project" : ""}`}
            >
              {chatProject ? (
                <Chat
                  key={`${snapshot.user.id}:${chatProject.id}`}
                  snapshot={snapshot}
                  project={chatProject}
                  onSelectProject={selectChatProject}
                  disabled={disabled}
                  requestedMessage={chatMessageTarget}
                  onRequestHandled={() => setChatMessageTarget(null)}
                  onRefresh={refresh}
                  onConvert={(message) => {
                    if (disabled) return;
                    setBusy(true);
                    void api.messages
                      .get({ id: message.id })
                      .then(async (details) => {
                        if (details.message.taskId) {
                          await refresh();
                          openTaskId(details.message.taskId);
                          return;
                        }
                        setSourceDetails(details);
                        setNewCategoryIds([]);
                        setNewStatus("todo");
                        setNewTask(true);
                        setTaskId(null);
                      })
                      .catch((cause) => toast.error(errorMessage(cause)))
                      .finally(() => setBusy(false));
                  }}
                  onTask={openTaskId}
                />
              ) : (
                <ChatProjects
                  snapshot={snapshot}
                  onSelect={selectChatProject}
                />
              )}
            </div>
          ) : (
            <>
              <div className="view-toolbar">
                <label className="search-box">
                  <Search size={15} />
                  <input
                    id="workspace-search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="タスクを検索…"
                    aria-label="タスクを検索"
                    maxLength={200}
                  />
                  <kbd>⌘ K</kbd>
                </label>
                <div className="toolbar-actions">
                  <button
                    type="button"
                    className={`toolbar-button ${filterOpen ? "selected" : ""}`}
                    aria-expanded={filterOpen}
                    onClick={() => setFilterOpen(!filterOpen)}
                  >
                    <SlidersHorizontal size={14} />
                    <span>絞り込み</span>
                  </button>
                  <button
                    type="button"
                    className={`toolbar-button ${sortPriority ? "selected" : ""}`}
                    aria-pressed={sortPriority}
                    onClick={() => setSortPriority(!sortPriority)}
                  >
                    <ArrowDownUp size={14} />
                    <span>{sortPriority ? "優先度順" : "並び替え"}</span>
                  </button>
                  <span className="toolbar-divider" />
                  <div className="add-view-wrap">
                    <button
                      type="button"
                      className="toolbar-button add-view-button"
                      aria-expanded={addMenu}
                      onClick={() => {
                        if (
                          !addMenu &&
                          snapshot.plan === "free" &&
                          snapshot.layout.views.length >=
                            viewLimit(snapshot.plan)
                        )
                          showPlanPrompt("self");
                        else setAddMenu(!addMenu);
                      }}
                      disabled={
                        disabled ||
                        snapshot.layout.views.length >= MAX_VIEWS ||
                        !snapshot.workspace
                      }
                    >
                      <Plus size={15} />
                      ビューを追加
                      <ChevronDown size={12} />
                    </button>
                    {addMenu && (
                      <div className="view-add-menu">
                        {(Object.keys(VIEW_LABELS) as ViewConfig["type"][]).map(
                          (type) => {
                            const Icon = VIEW_ICONS[type];
                            return (
                              <button
                                type="button"
                                key={type}
                                onClick={() => {
                                  setViewDialog({
                                    ...DEFAULT_LAYOUT.views[0],
                                    id: crypto.randomUUID(),
                                    title: VIEW_LABELS[type],
                                    type,
                                    width:
                                      type === "board" || type === "timeline"
                                        ? 3
                                        : 1,
                                    projectId: selectedProject,
                                  });
                                  setAddMenu(false);
                                }}
                              >
                                <Icon size={16} />
                                {VIEW_LABELS[type]}
                              </button>
                            );
                          },
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
              {filterOpen && (
                <div className="filter-bar">
                  <span>ステータス</span>
                  {["all", ...Object.keys(STATUS_LABELS)].map((s) => (
                    <button
                      type="button"
                      key={s}
                      className={filter === s ? "selected" : ""}
                      onClick={() => setFilter(s)}
                    >
                      {s === "all"
                        ? "すべて"
                        : STATUS_LABELS[s as keyof typeof STATUS_LABELS]}
                    </button>
                  ))}
                </div>
              )}
              {!snapshot.workspace ? (
                <div className="empty-workspace">
                  <Users size={36} />
                  <h2>チームからの招待をお待ちください</h2>
                  <p>
                    プロジェクトの管理者から受け取った招待リンクを開いて参加できます。
                  </p>
                </div>
              ) : !snapshot.projects.length ? (
                <div className="empty-workspace">
                  <FolderClosed size={36} />
                  <h2>最初のプロジェクトをつくりましょう</h2>
                  <p>
                    自分のタスクから始めて、あとからメンバーを招待できます。
                  </p>
                  <Button
                    className="primary-button"
                    onClick={() => setProjectDialog("new")}
                    disabled={disabled}
                  >
                    <Plus size={15} />
                    プロジェクトを作成
                  </Button>
                </div>
              ) : (
                <ViewGrid
                  views={snapshot.layout.views}
                  disabled={disabled}
                  saving={layoutEditor.saving}
                  onMove={(active, target, side) => {
                    // Editing turned off between letting go and saving: say
                    // why nothing was kept (the grid passes no error on), in
                    // the words the grid uses when it stops a drag for it:
                    // offline, busy or failing to load alike.
                    if (disabled || !snapshot?.workspace) {
                      toast.error(HALTED_MESSAGE);
                      return Promise.resolve();
                    }
                    return saveLayout((layout) => {
                      const views = [...layout.views];
                      const from = views.findIndex(
                        (view) => view.id === active,
                      );
                      const to = views.findIndex((view) => view.id === target);
                      if (from < 0 || to < 0) return layout;
                      const [moved] = views.splice(from, 1);
                      const index = side
                        ? views.findIndex((view) => view.id === target) +
                          (side === "after" ? 1 : 0)
                        : to;
                      views.splice(index, 0, moved);
                      return { ...layout, views };
                    });
                  }}
                >
                  {(view) => {
                    const effective = {
                      ...viewForScope(view, {
                        projectId: selectedProject,
                        mine: section === "mine",
                      }),
                      ...(sortPriority ? { sort: "priority" as const } : {}),
                      ...(filter !== "all"
                        ? {
                            status: filter as Task["status"],
                            statuses: [filter as Task["status"]],
                          }
                        : {}),
                    };
                    // Calendars keep completed tasks on their dates even when
                    // the completed-task setting hides them elsewhere.
                    const tasks = filterTasks(
                      effective.type === "calendar"
                        ? scopedTasks
                        : visibleTasks,
                      effective,
                      snapshot.user.id,
                      now,
                      snapshot.categories,
                    ).filter(
                      (t) =>
                        !query ||
                        `${t.title} ${t.description}`
                          .toLocaleLowerCase()
                          .includes(query.toLocaleLowerCase()),
                    );
                    return (
                      <ViewPanel
                        key={view.id}
                        view={view}
                        effectiveView={effective}
                        searching={Boolean(query) || filter !== "all"}
                        tasks={tasks}
                        snapshot={snapshot}
                        disabled={disabled}
                        onResize={(width) =>
                          saveLayout((layout) => ({
                            ...layout,
                            views: layout.views.map((item) =>
                              item.id === view.id ? { ...item, width } : item,
                            ),
                          }))
                        }
                        onOpen={openTask}
                        onChange={changeTask}
                        onSettings={() => setViewDialog(view)}
                        onDay={(date) =>
                          setCalendarDay({ date, view: effective })
                        }
                        onAdd={(status = "todo") =>
                          addTaskFrom(effective, status)
                        }
                      />
                    );
                  }}
                </ViewGrid>
              )}
              <div className="page-footnote">
                <CheckCheck size={13} />
                タスクの変更は、すべてのビューに反映されます。
              </div>
            </>
          )}
        </div>
      </main>
      {summaryCard && (
        <TaskSummaryDetails
          key={`${snapshot.user.id}:${selectedProject ?? "all"}:${section}:${summaryCard}`}
          card={summaryCard}
          snapshot={snapshot}
          projectId={selectedProject}
          mine={section === "mine"}
          now={now}
          online={readable}
          onClose={() => setSummaryCard(null)}
          disabled={disabled}
          onStatus={changeStatus}
          onOpen={(task) => {
            setSummaryCard(null);
            openTask(task);
          }}
        />
      )}
      {calendarDay && (
        <CalendarDayDialog
          key={`${snapshot.user.id}:${calendarDay.date}:${calendarDay.view.id}`}
          date={calendarDay.date}
          view={calendarDay.view}
          snapshot={snapshot}
          projectId={selectedProject}
          mine={section === "mine"}
          query={query}
          online={readable}
          disabled={disabled}
          onClose={() => setCalendarDay(null)}
          onStatus={changeStatus}
          onOpen={(task) => {
            setCalendarDay(null);
            openTask(task);
          }}
          onAdd={() => {
            addTaskFrom(calendarDay.view, "todo", calendarDay.date);
            setCalendarDay(null);
          }}
        />
      )}
      {(newTask || task) && (
        <TaskDialog
          key={task?.id ?? source?.id ?? "new"}
          snapshot={
            task && detail
              ? {
                  ...snapshot,
                  attachments: [
                    ...snapshot.attachments.filter(
                      (a) => a.targetType !== "task" || a.targetId !== task.id,
                    ),
                    ...detail.attachments,
                  ],
                }
              : snapshot
          }
          task={task}
          source={source}
          sourceAttachments={sourceDetails?.attachments}
          projectId={newProjectId ?? selectedProject ?? undefined}
          initialStatus={newStatus}
          initialDate={newDueDate}
          initialCategoryIds={newCategoryIds}
          onClose={closeTask}
          onSaved={refresh}
          onSource={setSourcePreviewId}
          disabled={disabled || (!!task && readable && taskDetails.isError)}
          readError={
            task && readable && taskDetails.isError
              ? errorMessage(taskDetails.error)
              : undefined
          }
          onRetryRead={() => void taskDetails.refetch()}
          retryingRead={taskDetails.isFetching}
        />
      )}
      {taskId && !task && !newTask && (
        <Modal title="タスクの詳細" onClose={closeTask}>
          <div className="modal-body stack-form">
            {taskDetails.isError ? (
              <>
                <p className="form-error" role="alert">
                  タスクを開けませんでした。{errorMessage(taskDetails.error)}
                </p>
                <Button
                  variant="outline"
                  disabled={!readable || taskDetails.isFetching}
                  onClick={() => void taskDetails.refetch()}
                >
                  再読み込み
                </Button>
              </>
            ) : readable ? (
              <p role="status">
                <LoaderCircle size={17} className="spin" /> 読み込み中…
              </p>
            ) : (
              <p>このタスクの詳細はオンラインで確認してください。</p>
            )}
          </div>
        </Modal>
      )}
      {sourcePreviewId && (
        <SourceDialog
          id={sourcePreviewId}
          snapshot={snapshot}
          onClose={() => setSourcePreviewId(null)}
        />
      )}
      {welcomeOpen && (
        <WelcomeGuide
          hasProjects={snapshot.projects.length > 0}
          onClose={closeWelcome}
        />
      )}
      {projectDialog && (
        <ProjectDialog
          key={projectDialog}
          snapshot={snapshot}
          project={snapshot.projects.find((p) => p.id === projectDialog)}
          onClose={() => setProjectDialog(null)}
          onSaved={async (id) => {
            await refresh();
            if (id) selectProject(id);
          }}
          disabled={disabled}
        />
      )}
      {viewDialog && (
        <ViewDialog
          view={viewDialog}
          projects={snapshot.projects}
          categories={snapshot.categories ?? []}
          people={snapshot.people}
          projectId={selectedProject}
          mine={section === "mine"}
          onClose={() => setViewDialog(null)}
          canDelete={
            snapshot.layout.views.length > 1 &&
            snapshot.layout.views.some((v) => v.id === viewDialog.id)
          }
          onSave={async (view) => {
            await saveLayout({
              ...snapshot.layout,
              views: snapshot.layout.views.some((v) => v.id === view.id)
                ? snapshot.layout.views.map((v) =>
                    v.id === view.id ? view : v,
                  )
                : [...snapshot.layout.views, view],
            });
          }}
          onDelete={() =>
            saveLayout({
              ...snapshot.layout,
              views: snapshot.layout.views.filter(
                (v) => v.id !== viewDialog.id,
              ),
            })
          }
        />
      )}
      {notificationsOpen && (
        <Modal title="通知" onClose={() => setNotificationsOpen(false)}>
          <div className="modal-body">
            <div className="notifications-head">
              <span>{unread}件の未読</span>
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled || !unread}
                onClick={() =>
                  void api.notifications
                    .read({})
                    .then(refresh)
                    .catch((err) => toast.error(errorMessage(err)))
                }
              >
                <CheckCheck size={14} />
                すべて既読
              </Button>
            </div>
            {snapshot.notifications.length ? (
              snapshot.notifications.map((n) => (
                <button
                  type="button"
                  className={`notification-item ${!n.readAt ? "unread" : ""}`}
                  key={n.id}
                  onClick={() => {
                    void api.notifications
                      .read({ id: n.id })
                      .then(refresh)
                      .catch((err) => toast.error(errorMessage(err)));
                    setNotificationsOpen(false);
                    if (n.taskId) {
                      openTaskId(n.taskId);
                    } else {
                      selectProject(n.projectId);
                      if (n.kind !== "host" && n.kind !== "retention")
                        setTab("chat");
                      if (n.messageId)
                        setChatMessageTarget({
                          projectId: n.projectId,
                          messageId: n.messageId,
                        });
                    }
                  }}
                  disabled={disabled}
                >
                  <span className="notification-symbol">
                    {n.kind === "mention" ? (
                      <MessageSquare size={17} />
                    ) : (
                      <Bell size={17} />
                    )}
                  </span>
                  <span>
                    <small>
                      {n.kind === "assignment"
                        ? "担当タスク"
                        : n.kind === "due"
                          ? "期限のお知らせ"
                          : n.kind === "completion"
                            ? "タスクの完了"
                            : n.kind === "host"
                              ? "ホストの引き継ぎ"
                              : n.kind === "retention"
                                ? "保存期間のお知らせ"
                                : "メンション"}
                    </small>
                    <strong>{n.title}</strong>
                    <time>
                      {new Date(n.createdAt).toLocaleDateString("ja-JP")}
                    </time>
                  </span>
                  {!n.readAt && <i />}
                </button>
              ))
            ) : (
              <div className="empty-notifications">
                <Inbox size={34} />
                <h3>いまは通知がありません</h3>
                <p>担当タスクやメンションのお知らせがここに届きます。</p>
              </div>
            )}
          </div>
        </Modal>
      )}
      {settingsOpen && (
        <SettingsDialog
          key={planRequest}
          snapshot={snapshot}
          disabled={disabled}
          initialSection={planRequest ? "plan" : undefined}
          onClose={closeSettings}
          onProfile={() => openProfile(true)}
          onRecurring={() => {
            closeSettings();
            setRecurringOpen(true);
          }}
          onFriends={() => {
            closeSettings();
            setFriendsOpen(true);
          }}
          onAccountDeletion={() => {
            closeSettings();
            setAccountDeletionOpen(true);
          }}
          onWelcomeGuide={() => {
            closeSettings();
            setWelcomeOpen(true);
          }}
          onTheme={(theme) => saveLayout((layout) => ({ ...layout, theme }))}
          onCompletedVisibility={(completedTaskVisibility) =>
            saveLayout((layout) => ({ ...layout, completedTaskVisibility }))
          }
        />
      )}
      {planPrompt && (
        <PlanLimitPrompt
          prompt={planPrompt}
          onOpenPlan={() => {
            setPlanRequest((count) => count + 1);
            setSettingsOpen(true);
          }}
          onClose={() => setPlanPrompt(null)}
        />
      )}
      {accountDeletionOpen && (
        <AccountDeletionDialog
          key={snapshot.user.id}
          disabled={disabled}
          onClose={() => setAccountDeletionOpen(false)}
          onDeleted={afterAccountDeletion}
        />
      )}
      {profileOpen && (
        <Modal
          title="プロフィール"
          closeOnBackdrop
          onClose={() => setProfileOpen(false)}
        >
          <div className="modal-body stack-form">
            {profileFromSettings && (
              <Button
                variant="ghost"
                className="settings-back"
                onClick={() => {
                  setProfileOpen(false);
                  setSettingsOpen(true);
                }}
              >
                <ChevronLeft size={17} />
                設定に戻る
              </Button>
            )}
            <ProfileSettings
              key={snapshot.user.id}
              snapshot={snapshot}
              disabled={disabled}
              onRefresh={refresh}
              onLogout={logout}
            />
          </div>
        </Modal>
      )}
      {friendsOpen && (
        <FriendsDialog
          key={snapshot.user.id}
          snapshot={snapshot}
          disabled={disabled}
          onClose={() => setFriendsOpen(false)}
          onBack={() => {
            setFriendsOpen(false);
            setSettingsOpen(true);
          }}
          onJoined={async (id) => {
            await refresh();
            selectProject(id);
          }}
        />
      )}
      {friendPrompt?.userId === snapshot.user.id && (
        <FriendPrompt
          key={`${snapshot.user.id}:${JSON.stringify(friendPrompt.candidate.source)}`}
          candidate={friendPrompt.candidate}
          disabled={disabled}
          onClose={() => setFriendPrompt(null)}
        />
      )}
      {recurringOpen && (
        <RecurringTaskManager
          key={snapshot.user.id}
          snapshot={snapshot}
          disabled={disabled}
          onClose={() => setRecurringOpen(false)}
          onBack={() => {
            setRecurringOpen(false);
            setSettingsOpen(true);
          }}
          onRefresh={refresh}
        />
      )}
      {invitation && (
        <Modal
          title="プロジェクトへの招待"
          onClose={() => {
            setInvitation("");
            setInvitationRefusal("");
            sessionStorage.removeItem("taskroom-invite");
            history.replaceState(null, "", location.pathname + location.search);
          }}
        >
          <div ref={invitationBody} className="modal-body stack-form">
            <Users size={30} />
            <p>
              {snapshot.user.email} で、招待されたプロジェクトに参加します。
            </p>
            <Button
              className="primary-button"
              disabled={busy || disabled}
              onClick={() => {
                setBusy(true);
                setInvitationRefusal("");
                void api.invitations
                  .accept({
                    token: invitation,
                    operationId: crypto.randomUUID(),
                  })
                  .then(async (result) => {
                    if (
                      result.friendCandidate &&
                      !result.friendCandidate.isFriend
                    )
                      setFriendPrompt({
                        userId: snapshot.user.id,
                        candidate: result.friendCandidate,
                      });
                    setInvitation("");
                    sessionStorage.removeItem("taskroom-invite");
                    history.replaceState(
                      null,
                      "",
                      location.pathname + location.search,
                    );
                    await refresh();
                    selectProject(result.projectId);
                    toast.success("プロジェクトに参加しました");
                  })
                  .catch((err) => {
                    // The app's toasts are behind the dialog while it is open.
                    if (planLimitErrorData(err) && invitationBody.current)
                      setInvitationRefusal(errorMessage(err));
                    else toast.error(errorMessage(err));
                  })
                  .finally(() => setBusy(false));
              }}
            >
              プロジェクトに参加
              <ArrowRight size={15} />
            </Button>
            {invitationRefusal && (
              <p className="form-error" role="alert">
                {invitationRefusal}
              </p>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
