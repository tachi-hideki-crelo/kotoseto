import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardCode,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import {
  DEFAULT_SUMMARY_CARDS,
  type Plan,
  planLimitErrorData,
  retentionDescription,
  SUMMARY_CARD_IDS,
  type SummaryCard,
  summarizeTasks,
  type Task,
  type TaskSummary,
} from "@taskroom/shared";
import {
  CalendarClock,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  List,
  LoaderCircle,
  Settings2,
  Sun,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { errorMessage } from "../lib/api";
import { useRevealPlanLimit } from "../lib/plan-limit";
import { Button, Modal } from "./common";

export const SUMMARY_CARDS = {
  all: {
    label: "すべてのタスク",
    description: "完了したものを含むタスクの総数。",
    icon: List,
  },
  today: {
    label: "今日が期限",
    description: "今日が期限の未完了タスク",
    icon: Sun,
  },
  upcoming: {
    label: "３日以内",
    description:
      "明日〜3日後が期限の未完了タスク。今日が期限のものは含みません。",
    icon: CalendarClock,
  },
  overdue: {
    label: "期限切れ",
    description: "期限が過ぎている未完了タスク",
    icon: CircleAlert,
  },
  completed: {
    label: "完了したタスク",
    description: "完了したタスクの数。",
    icon: CircleCheck,
  },
  progress: {
    label: "チームの進捗",
    description: "タスク全体に対する完了したタスクの割合",
    icon: CircleCheck,
  },
  todo: {
    label: "未着手",
    description: "ステータスが未着手のタスク",
    icon: CircleDashed,
  },
  in_progress: {
    label: "進行中",
    description: "ステータスが進行中のタスク",
    icon: LoaderCircle,
  },
} satisfies Record<
  SummaryCard,
  { label: string; description: string; icon: typeof List }
>;

// Cards that count completed tasks also say how long those are kept.
export function summaryCardDescription(
  card: SummaryCard,
  plan: Plan | undefined,
): string {
  const { description } = SUMMARY_CARDS[card];
  return card === "all" || card === "completed"
    ? `${description}${retentionDescription(plan)}`
    : description;
}

export default function TaskOverview({
  tasks,
  serverSummary,
  summaryError = false,
  onRetrySummary,
  cards = DEFAULT_SUMMARY_CARDS,
  plan,
  disabled,
  onSave,
  onSelect,
}: {
  tasks: Task[];
  serverSummary?: TaskSummary;
  summaryError?: boolean;
  onRetrySummary?: () => void;
  cards?: SummaryCard[];
  plan: Plan | undefined;
  disabled: boolean;
  onSave: (cards: SummaryCard[]) => Promise<void>;
  onSelect: (card: SummaryCard) => void;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeCard, setActiveCard] = useState<SummaryCard | null>(null);
  const [pendingOrder, setPendingOrder] = useState<SummaryCard[] | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [orderError, setOrderError] = useState("");
  const suppressClickUntil = useRef(0);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: {
        start: [KeyboardCode.Space],
        cancel: [KeyboardCode.Esc],
        end: [KeyboardCode.Space, KeyboardCode.Enter, KeyboardCode.Tab],
      },
    }),
  );
  const orderedCards = pendingOrder ?? cards;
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
  const summary = { ...summarizeTasks(tasks, now), ...serverSummary };
  return (
    <>
      <div className="overview-controls">
        <span>
          タスクの概要{" "}
          <small className="overview-drag-hint">ドラッグで並び替え</small>
        </span>
        <button
          type="button"
          className="toolbar-button"
          onClick={() => setSettingsOpen(true)}
          disabled={disabled || savingOrder}
        >
          <Settings2 size={15} />
          表示するカード
        </button>
      </div>
      {orderedCards.length ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          accessibility={{
            screenReaderInstructions: {
              draggable:
                "スペースキーでカードを持ち上げ、矢印キーで移動し、スペースキーで確定します。Escapeキーで取り消します。",
            },
            announcements: {
              onDragStart: ({ active }) =>
                `${SUMMARY_CARDS[active.id as SummaryCard].label}の並び替えを開始しました。`,
              onDragOver: ({ over }) =>
                over
                  ? `${SUMMARY_CARDS[over.id as SummaryCard].label}の位置に移動します。`
                  : undefined,
              onDragEnd: () => "並び替えを確定しました。",
              onDragCancel: () => "並び替えを取り消しました。",
            },
          }}
          onDragStart={({ active }) => {
            setOrderError("");
            setActiveCard(active.id as SummaryCard);
          }}
          onDragCancel={() => {
            setActiveCard(null);
            suppressClickUntil.current = Date.now() + 300;
          }}
          onDragEnd={({ active, over }) => {
            setActiveCard(null);
            suppressClickUntil.current = Date.now() + 300;
            if (!over || active.id === over.id || disabled || savingOrder)
              return;
            const from = orderedCards.indexOf(active.id as SummaryCard);
            const to = orderedCards.indexOf(over.id as SummaryCard);
            if (from < 0 || to < 0) return;
            const next = arrayMove(orderedCards, from, to);
            setPendingOrder(next);
            setSavingOrder(true);
            void onSave(next)
              .catch(() =>
                setOrderError(
                  "並び順を保存できませんでした。接続を確認して、もう一度並び替えてください。",
                ),
              )
              .finally(() => {
                setPendingOrder(null);
                setSavingOrder(false);
              });
          }}
        >
          <SortableContext items={orderedCards} strategy={rectSortingStrategy}>
            <section
              className="overview-strip"
              aria-label="タスクの概要"
              data-card-count={orderedCards.length}
              aria-busy={savingOrder}
            >
              {orderedCards.map((id) => (
                <SortableSummaryCard
                  key={id}
                  id={id}
                  summary={summary}
                  disabled={disabled || savingOrder}
                  onSelect={() => {
                    if (Date.now() > suppressClickUntil.current) onSelect(id);
                  }}
                />
              ))}
            </section>
          </SortableContext>
          {createPortal(
            <DragOverlay dropAnimation={null} zIndex={10000}>
              {activeCard && (
                <div
                  className={`overview-item overview-${activeCard} overview-drag-overlay`}
                >
                  <SummaryCardContent id={activeCard} summary={summary} />
                </div>
              )}
            </DragOverlay>,
            document.body,
          )}
        </DndContext>
      ) : (
        <p className="overview-empty">
          カードは非表示です。「表示するカード」からいつでも追加できます。
        </p>
      )}
      {orderError && (
        <p className="form-error" role="alert">
          {orderError}
        </p>
      )}
      {settingsOpen && (
        <SummaryCardsDialog
          cards={cards}
          plan={plan}
          disabled={disabled}
          onSave={onSave}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {summaryError && (
        <p className="overview-summary-error" role="status">
          集計を更新できませんでした。
          <button type="button" onClick={onRetrySummary}>
            再読み込み
          </button>
        </p>
      )}
    </>
  );
}

function SortableSummaryCard({
  id,
  summary,
  disabled,
  onSelect,
}: {
  id: SummaryCard;
  summary: TaskSummary;
  disabled: boolean;
  onSelect: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled });
  return (
    <button
      ref={setNodeRef}
      type="button"
      className={`overview-item overview-${id} ${isDragging ? "overview-dragging" : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
      aria-disabled={false}
      aria-label={`${SUMMARY_CARDS[id].label}の詳細を見る`}
      aria-haspopup="dialog"
      onClick={onSelect}
    >
      <SummaryCardContent id={id} summary={summary} />
    </button>
  );
}

function SummaryCardContent({
  id,
  summary,
}: {
  id: SummaryCard;
  summary: TaskSummary;
}) {
  const { label, icon: Icon } = SUMMARY_CARDS[id];
  return (
    <>
      <span className={`stat-icon stat-${id}`}>
        <Icon size={17} />
      </span>
      <span className="overview-label">{label}</span>
      <ChevronRight size={16} className="overview-chevron" aria-hidden="true" />
      <strong>{summary[id]}</strong>
    </>
  );
}

function SummaryCardsDialog({
  cards,
  plan,
  disabled,
  onSave,
  onClose,
}: {
  cards: SummaryCard[];
  plan: Plan | undefined;
  disabled: boolean;
  onSave: (cards: SummaryCard[]) => Promise<void>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState(cards);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorRef, reveal] = useRevealPlanLimit<HTMLParagraphElement>();
  return (
    <Modal title="表示するカード" onClose={onClose}>
      <form
        className="modal-body stack-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || disabled) return;
          setBusy(true);
          setError("");
          void onSave(selected)
            .then(onClose)
            .catch((cause) => {
              setError(
                planLimitErrorData(cause)
                  ? errorMessage(cause)
                  : "保存できませんでした。選択は保持されています。接続を確認して、もう一度保存してください。",
              );
              reveal(cause);
            })
            .finally(() => setBusy(false));
        }}
      >
        <p className="form-hint">
          TOPに置いておきたい項目を選んでください。選択はあなたのアカウントに保存されます。
        </p>
        <fieldset className="summary-choices" disabled={busy || disabled}>
          <legend className="sr-only">表示する項目</legend>
          {SUMMARY_CARD_IDS.map((id) => {
            const { label, icon: Icon } = SUMMARY_CARDS[id];
            return (
              <label
                className={`summary-choice ${selected.includes(id) ? "selected" : ""}`}
                key={id}
              >
                <input
                  type="checkbox"
                  aria-label={label}
                  checked={selected.includes(id)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSelected((value) =>
                      checked
                        ? [...value, id]
                        : value.filter((card) => card !== id),
                    );
                  }}
                />
                <span className={`stat-icon stat-${id}`}>
                  <Icon size={18} />
                </span>
                <span>
                  <strong>{label}</strong>
                  <small>{summaryCardDescription(id, plan)}</small>
                </span>
              </label>
            );
          })}
        </fieldset>
        {error && (
          <p ref={errorRef} className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            キャンセル
          </Button>
          <Button
            type="submit"
            className="primary-button"
            disabled={busy || disabled}
          >
            {busy ? "保存中…" : "保存する"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
