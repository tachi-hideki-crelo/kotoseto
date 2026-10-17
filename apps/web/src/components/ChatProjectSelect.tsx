import type { Project, Snapshot } from "@taskroom/shared";
import { ChevronDown } from "lucide-react";
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import ChatProjects from "./ChatProjects";

export function ChatProjectSelect({
  snapshot,
  project,
  onSelect,
}: {
  snapshot: Snapshot;
  project: Project;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLFieldSetElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    dropdown = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (open)
      (
        dropdown.current?.querySelector<HTMLButtonElement>(
          '[aria-current="page"]',
        ) ??
        dropdown.current?.querySelector<HTMLButtonElement>(
          ".chat-project-option",
        )
      )?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    const element = root.current;
    if (!open || !element) return;
    const document = element.ownerDocument;
    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(element)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  function keyDown(event: KeyboardEvent<HTMLFieldSetElement>) {
    if (event.defaultPrevented) return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
      return;
    }
    const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
    if (!open) {
      if (arrow) {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (!arrow && event.key !== "Home" && event.key !== "End") return;
    const options = Array.from(
      dropdown.current?.querySelectorAll<HTMLButtonElement>(
        ".chat-project-option",
      ) ?? [],
    );
    if (!options.length) return;
    event.preventDefault();
    const active = root.current?.ownerDocument.activeElement;
    const current =
      active instanceof HTMLButtonElement ? options.indexOf(active) : -1;
    const index =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? options.length - 1
          : current < 0
            ? event.key === "ArrowDown"
              ? 0
              : options.length - 1
            : (current +
                (event.key === "ArrowDown" ? 1 : -1) +
                options.length) %
              options.length;
    const option = options[index];
    option.focus({ preventScroll: true });
    const list = option.parentElement;
    if (!list) return;
    const bounds = list.getBoundingClientRect(),
      selected = option.getBoundingClientRect();
    list.scrollTop +=
      selected.top < bounds.top
        ? selected.top - bounds.top
        : Math.max(0, selected.bottom - bounds.bottom);
  }
  return (
    <fieldset
      ref={root}
      className="chat-project-select"
      aria-label="チャットのプロジェクト"
      onKeyDown={keyDown}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false);
      }}
    >
      <h2>
        <button
          ref={trigger}
          type="button"
          className="chat-project-title"
          aria-label={`プロジェクトを選択：${project.name}`}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
        >
          <span>{project.name}</span>
          <ChevronDown size={18} />
        </button>
      </h2>
      {open && (
        <div ref={dropdown} id={id} className="chat-project-dropdown">
          <ChatProjects
            snapshot={snapshot}
            selectedProjectId={project.id}
            onSelect={(projectId) => {
              setOpen(false);
              if (projectId === project.id)
                trigger.current?.focus({ preventScroll: true });
              else onSelect(projectId);
            }}
          />
        </div>
      )}
    </fieldset>
  );
}
