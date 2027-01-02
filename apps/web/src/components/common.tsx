import {
  ALLOWED_MIMES,
  type Attachment,
  categoriesOf,
  deadline,
  hasDescription,
  MAX_FILE_SIZE,
  mentionSegments,
  type Person,
  PRIORITY_LABELS,
  PROJECT_COLORS,
  type Priority,
  type Project,
  planLimitErrorData,
  type Snapshot,
  STATUS_LABELS,
  type Status,
  safeAvatarSource,
  type Task,
  type TaskCategory,
  tokyoDate,
} from "@taskroom/shared";
import { Button } from "@taskroom/ui/components/button";
import {
  AlignLeft,
  Check,
  CheckCircle2,
  Circle,
  Clock3,
  FileText,
  LoaderCircle,
  Paperclip,
  SignalHigh,
  SignalLow,
  SignalMedium,
  X,
} from "lucide-react";
import {
  Children,
  type CSSProperties,
  cloneElement,
  isValidElement,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { z } from "zod";
import { reportPlanLimit, useRevealPlanLimit } from "../lib/plan-limit";

export { Button };
export function WorkspaceSprout() {
  return (
    <svg
      className="workspace-sprout"
      viewBox="0 0 180 125"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle className="sprout-sun" cx="32" cy="30" r="13" />
      <path
        className="sprout-leaf"
        d="M99 106C72 71 90 18 145 7C156 53 136 84 99 106Z"
      />
      <path
        className="sprout-leaf-light"
        d="M93 110C52 100 40 76 48 53C80 55 96 79 93 110Z"
      />
      <path
        className="sprout-leaf-blue"
        d="M103 112C108 78 131 65 155 72C149 99 131 112 103 112Z"
      />
      <path
        className="sprout-stem"
        d="M99 116C100 85 112 57 133 33M99 116C89 92 73 75 59 66M100 116C114 97 129 88 143 82"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        className="sprout-ground"
        d="M9 125C16 107 41 104 61 113C77 98 112 97 129 114C147 103 171 109 180 125H9Z"
      />
    </svg>
  );
}
export function Avatar({
  person,
  size = "small",
}: {
  person?: Pick<Person, "id" | "name"> & Partial<Pick<Person, "image">>;
  size?: "small" | "large";
}) {
  const c = person ? person.id.charCodeAt(person.id.length - 1) % 4 : 0;
  const image = safeAvatarSource(person?.image);
  const [failedImage, setFailedImage] = useState<string | null>(null);
  return (
    <span
      className={`avatar avatar-${c} avatar-${size}`}
      title={person?.name ?? "未割り当て"}
    >
      {image && image !== failedImage ? (
        <img
          src={image}
          alt={person?.name ?? ""}
          referrerPolicy="no-referrer"
          onError={() => setFailedImage(image)}
        />
      ) : (
        (person?.name.slice(0, 1) ?? "−")
      )}
    </span>
  );
}
export function ProjectDot({
  color,
  emoji,
}: {
  color: string;
  emoji?: Project["emoji"];
}) {
  return emoji ? (
    <span className="project-emoji" aria-hidden="true">
      {emoji}
    </span>
  ) : (
    <span className="project-dot" style={{ backgroundColor: color }} />
  );
}
export function ProjectBadge({ project }: { project?: Project }) {
  return project ? (
    <span
      className="project-badge"
      style={{ "--project-color": project.color } as CSSProperties}
    >
      <ProjectDot color={project.color} emoji={project.emoji} />
      <span>{project.name}</span>
    </span>
  ) : null;
}
// One category shows its emoji and name, several only their emojis, so that a
// row never grows with them. The names stay readable by voice and on hover.
function CategoryBadges({ categories }: { categories: TaskCategory[] }) {
  if (!categories.length) return null;
  const names = categories.map((category) => category.name).join("、");
  const [only] = categories;
  return categories.length === 1 ? (
    <span
      className="category-badge"
      style={{ "--category-color": only.color } as CSSProperties}
      title={names}
    >
      <span className="category-emoji" aria-hidden="true">
        {only.emoji}
      </span>
      <span className="category-name">{only.name}</span>
    </span>
  ) : (
    <span className="category-emojis" title={names}>
      {categories.map((category) => (
        <span className="category-emoji" aria-hidden="true" key={category.id}>
          {category.emoji}
        </span>
      ))}
      <span className="sr-only">{names}</span>
    </span>
  );
}
/** Names a button that opens a task, for where its label replaces what it shows. */
export function openTaskLabel(
  task: Pick<Task, "title" | "categoryIds">,
  snapshot: Pick<Snapshot, "categories">,
) {
  const names = categoriesOf(task.categoryIds, snapshot.categories)
    .map((category) => category.name)
    .join("、");
  return `${task.title}の詳細を開く${names ? `（カテゴリ：${names}）` : ""}`;
}
/** The project and the categories of a task, on one line. */
export function TaskLabels({
  task,
  snapshot,
}: {
  task: Pick<Task, "projectId" | "categoryIds">;
  snapshot: Pick<Snapshot, "projects" | "categories">;
}) {
  return (
    <span className="task-labels">
      <ProjectBadge
        project={snapshot.projects.find((p) => p.id === task.projectId)}
      />
      <CategoryBadges
        categories={categoriesOf(task.categoryIds, snapshot.categories)}
      />
    </span>
  );
}
export function ColorOptions({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (color: (typeof PROJECT_COLORS)[number]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="color-options">
      {PROJECT_COLORS.map((color) => (
        <button
          type="button"
          key={color}
          className="color-option"
          style={{ backgroundColor: color }}
          aria-label={`カラー ${color}`}
          aria-pressed={value === color}
          onClick={() => onChange(color)}
          disabled={disabled}
        >
          {value === color && <Check size={17} />}
        </button>
      ))}
    </div>
  );
}
// 説明が入力されているタスクのタイトル横に付ける目印。
export function DescriptionMark({ task }: { task: Task }) {
  if (!hasDescription(task)) return null;
  return (
    // ボタン名に混ざらないよう読み上げ対象から外し、ホバーで意味を示す。
    <span className="description-mark" aria-hidden="true" title="説明あり">
      <AlignLeft size={13} aria-hidden />
    </span>
  );
}
export function PriorityBadge({ priority }: { priority: Priority }) {
  const Icon =
    priority === "urgent" || priority === "high"
      ? SignalHigh
      : priority === "medium"
        ? SignalMedium
        : SignalLow;
  return (
    <span className={`priority priority-${priority}`}>
      <Icon size={13} />
      {PRIORITY_LABELS[priority]}
    </span>
  );
}
export function StatusBadge({ status }: { status: Status }) {
  const Icon =
    status === "done"
      ? CheckCircle2
      : status === "in_progress"
        ? Clock3
        : Circle;
  return (
    <span className={`status status-${status}`}>
      <Icon size={12} />
      {STATUS_LABELS[status]}
    </span>
  );
}
// The mark changes on the tap itself. The save and the refresh that follows can
// take a moment, and an unchanged box reads as a missed tap. The guess is
// dropped when the write settles (the refreshed task shows the saved state, or
// the old one after a failure) and whenever the task itself changes.
export function TaskCheck({
  task,
  onToggle,
  disabled,
}: {
  task: Task;
  onToggle: () => unknown;
  disabled: boolean;
}) {
  const [optimistic, setOptimistic] = useState<{
    version: number;
    done: boolean;
  } | null>(null);
  const done =
    optimistic && optimistic.version === task.version
      ? optimistic.done
      : task.status === "done";
  return (
    <button
      type="button"
      className={`task-check ${done ? "checked" : ""}`}
      aria-pressed={done}
      aria-label={`${task.title}を${done ? "未着手に戻す" : "完了にする"}`}
      onClick={() => {
        if (optimistic && optimistic.version === task.version) return;
        const guess = { version: task.version, done: task.status !== "done" };
        setOptimistic(guess);
        const result = onToggle();
        const settle = () =>
          setOptimistic((current) => (current === guess ? null : current));
        // The caller shows its own errors; a rejection only ends the guess.
        if (result instanceof Promise) void result.then(settle, settle);
        else settle();
      }}
      disabled={disabled}
    >
      {done && <Check size={12} />}
    </button>
  );
}
export function DueBadge({ task }: { task: Task }) {
  const due = deadline(task);
  if (!due) return <span className="muted">期限なし</span>;
  const today = tokyoDate();
  const overdue = due < today && task.status !== "done";
  return (
    <span className={`due ${overdue ? "overdue" : ""}`}>
      {due === today
        ? "今日"
        : `${Number(due.slice(5, 7))}/${Number(due.slice(8, 10))}`}
      {task.dueAt &&
        ` ${new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo" }).format(new Date(task.dueAt))}`}
    </span>
  );
}
const openModals: HTMLDialogElement[] = [];
/** The dialog in front, or null. Everything outside it is inert. */
export function frontModal(): HTMLDialogElement | null {
  return openModals.at(-1) ?? null;
}
export function Modal({
  title,
  children,
  onClose,
  drawer = false,
  wide = false,
  closeOnBackdrop = true,
  onBackdrop,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  drawer?: boolean;
  wide?: boolean;
  closeOnBackdrop?: boolean;
  // A click outside the dialog runs this instead of onClose (for example, to save).
  onBackdrop?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const titleId = useRef(`dialog-${crypto.randomUUID()}`).current;
  // The backdrop and the dialog's own border/padding both target <dialog>.
  function isBackdrop(event: {
    target: EventTarget;
    currentTarget: HTMLDialogElement;
    clientX: number;
    clientY: number;
  }) {
    if (event.target !== event.currentTarget) return false;
    const bounds = event.currentTarget.getBoundingClientRect();
    return (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    );
  }
  useEffect(() => {
    const dialog = ref.current;
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialog?.showModal();
    if (dialog) openModals.push(dialog);
    return () => {
      if (dialog) openModals.splice(openModals.indexOf(dialog), 1);
      dialog?.close();
      if (previousFocus?.isConnected)
        previousFocus.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`${drawer ? "task-dialog" : "modal"} ${wide ? "modal-wide" : ""}`}
      onPointerDown={(event) => {
        backdropPress.current =
          closeOnBackdrop &&
          event.isPrimary &&
          event.button === 0 &&
          isBackdrop(event);
      }}
      onPointerCancel={() => {
        backdropPress.current = false;
      }}
      onClick={(event) => {
        const shouldClose =
          closeOnBackdrop &&
          backdropPress.current &&
          event.button === 0 &&
          isBackdrop(event);
        backdropPress.current = false;
        if (shouldClose) (onBackdrop ?? onClose)();
      }}
      onKeyDown={(event) => {
        if (
          closeOnBackdrop &&
          event.key === "Escape" &&
          !event.defaultPrevented
        ) {
          event.preventDefault();
          onClose();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      aria-labelledby={titleId}
    >
      <div className="dialog-header">
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="閉じる"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const generatedId = useId();
  let controlId = generatedId,
    found = false;
  function connect(node: ReactNode): ReactNode {
    return Children.map(node, (child) => {
      if (!isValidElement<{ id?: string; children?: ReactNode }>(child))
        return child;
      if (
        !found &&
        typeof child.type === "string" &&
        ["input", "select", "textarea"].includes(child.type)
      ) {
        found = true;
        controlId = child.props.id ?? generatedId;
        return cloneElement(child, { id: controlId });
      }
      if (child.props.children)
        return cloneElement(child, { children: connect(child.props.children) });
      return child;
    });
  }
  const controls = connect(children);
  return (
    <div className="field">
      <label htmlFor={controlId}>{label}</label>
      {controls}
    </div>
  );
}
export interface Uploaded {
  id: string;
  name: string;
  size: number;
  mime: string;
}
export function UploadField({
  projectId,
  files,
  setFiles,
  disabled,
  onBusy,
  lockedIds = [],
}: {
  projectId: string;
  files: Uploaded[];
  setFiles: (files: Uploaded[]) => void;
  disabled: boolean;
  onBusy?: (value: boolean) => void;
  lockedIds?: string[];
}) {
  const [busy, setBusy] = useState(false);
  // The message of an upload that hit a plan limit, for the project it was for.
  const [refusal, setRefusal] = useState<{
    projectId: string;
    message: string;
  } | null>(null);
  const [refusalRef, reveal] = useRevealPlanLimit<HTMLParagraphElement>();
  const input = useRef<HTMLInputElement>(null);
  async function uploadFiles(selected: FileList | null) {
    if (!selected) return;
    setRefusal(null);
    if (files.length + selected.length > 5) {
      toast.error("添付は5件までです");
      return;
    }
    setBusy(true);
    onBusy?.(true);
    const result = [...files];
    try {
      for (const file of Array.from(selected)) {
        if (file.size > MAX_FILE_SIZE)
          throw new Error(`${file.name} は20MBを超えています`);
        const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
        const mime = Object.entries(ALLOWED_MIMES).find(([, extensions]) =>
          extensions.includes(ext),
        )?.[0];
        if (!mime) throw new Error("画像・PDF・Office文書を選択してください");
        const response = await fetch(
          `/api/files/${encodeURIComponent(projectId)}`,
          {
            method: "POST",
            headers: {
              "Content-Type": mime,
              "X-File-Name": encodeURIComponent(file.name),
              "X-Upload-Id": crypto.randomUUID(),
            },
            body: file,
          },
        );
        const json = await response.json();
        if (!response.ok) {
          const { message, data } = z
            .object({
              message: z.string().optional(),
              data: z.unknown().optional(),
            })
            .parse(json);
          const refused = Object.assign(
            new Error(message ?? "アップロードできませんでした"),
            { data },
          );
          reportPlanLimit(refused);
          throw refused;
        }
        result.push(
          z
            .object({
              id: z.string(),
              name: z.string(),
              size: z.number(),
              mime: z.string(),
            })
            .parse(json),
        );
        setFiles([...result]);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "アップロードできませんでした";
      // The app's toasts are behind an open dialog. Once this field is gone, a
      // toast is the only place left.
      if (planLimitErrorData(error) && input.current) {
        setRefusal({ projectId, message });
        reveal(error);
      } else toast.error(message);
    } finally {
      setBusy(false);
      onBusy?.(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <div className="upload-field">
      <div className="upload-files">
        {files.map((f) => (
          <span className="file-chip" key={f.id}>
            <FileText size={14} />
            <span>{f.name}</span>
            <button
              type="button"
              aria-label={`${f.name}を添付から外す`}
              onClick={() => setFiles(files.filter((item) => item.id !== f.id))}
              disabled={disabled || busy || lockedIds.includes(f.id)}
              title={
                lockedIds.includes(f.id)
                  ? "元投稿の添付は登録後に変更できます"
                  : undefined
              }
            >
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
      <input
        ref={input}
        type="file"
        multiple
        accept={Object.values(ALLOWED_MIMES)
          .flat()
          .map((v) => `.${v}`)
          .join(",")}
        hidden
        onChange={(e) => void uploadFiles(e.target.files)}
      />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => input.current?.click()}
        disabled={disabled || busy || files.length >= 5 || !projectId}
      >
        {busy ? (
          <LoaderCircle size={14} className="spin" />
        ) : (
          <Paperclip size={14} />
        )}
        添付ファイル<span className="file-limit">各20MBまで</span>
      </Button>
      {refusal?.projectId === projectId && (
        <p ref={refusalRef} className="form-error" role="alert">
          {refusal.message}
        </p>
      )}
    </div>
  );
}
export function AttachmentList({ attachments }: { attachments: Attachment[] }) {
  return (
    <div className="attachment-list">
      {attachments.map((a) => (
        <a
          key={`${a.id}-${a.targetId}`}
          className="attachment-link"
          href={`/api/files/${a.id}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {a.mime.startsWith("image/") ? (
            <img src={`/api/files/${a.id}`} alt={a.name} loading="lazy" />
          ) : (
            <FileText size={20} />
          )}
          <span>
            {a.name}
            <small>
              {a.size < 1024 * 1024
                ? `${Math.ceil(a.size / 1024)} KB`
                : `${(a.size / 1024 / 1024).toFixed(1)} MB`}
            </small>
          </span>
        </a>
      ))}
    </div>
  );
}
export function MessageText({
  body,
  people = [],
}: {
  body: string;
  people?: Person[];
}) {
  const parts = body.split(/(https?:\/\/[^\s<>]+)/g);
  return (
    <>
      {parts.map((part, index) =>
        /^https?:\/\//.test(part) ? (
          <a
            key={`${index}-${part}`}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
          >
            {part}
          </a>
        ) : (
          <span key={`${index}-${part}`}>
            {mentionSegments(part, people).map((segment, i) =>
              segment.mention ? (
                <span key={`${i}-${segment.text}`} className="message-mention">
                  {segment.text}
                </span>
              ) : (
                segment.text
              ),
            )}
          </span>
        ),
      )}
    </>
  );
}
