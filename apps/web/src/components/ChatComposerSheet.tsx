import { SquarePen, X } from "lucide-react";
import { type ComponentProps, useEffect, useId, useRef, useState } from "react";
import { ChatComposer } from "./ChatComposer";

export function ChatComposerSheet({
  onBusy,
  onPosted,
  ...props
}: ComponentProps<typeof ChatComposer>) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false);
  const panel = useRef<HTMLElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    restoreFocus = useRef(false);
  const id = useId();
  const hasDraft = Boolean(props.draft.body || props.draft.files.length);
  const label = props.rootId ? "返信を送る" : "メッセージを送る";
  useEffect(() => {
    if (!open) {
      if (restoreFocus.current) trigger.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
      return;
    }
    const input = panel.current?.querySelector("textarea");
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  }, [open]);
  useEffect(() => {
    onBusy?.(busy);
    return () => onBusy?.(false);
  }, [busy, onBusy]);
  useEffect(() => {
    const element = panel.current;
    if (!open || busy || !element) return;
    const document = element.ownerDocument;
    let outsidePress: { x: number; y: number } | null = null;
    const inside = (event: Event) => event.composedPath().includes(element);
    const down = (event: PointerEvent) => {
      outsidePress =
        event.isPrimary && event.button === 0 && !inside(event)
          ? { x: event.clientX, y: event.clientY }
          : null;
    };
    const cancel = () => {
      outsidePress = null;
    };
    const click = (event: MouseEvent) => {
      const press = outsidePress;
      outsidePress = null;
      if (
        !press ||
        event.button !== 0 ||
        inside(event) ||
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8
      )
        return;
      // Let the tapped control keep focus; scrolling or selecting text isn't a tap.
      restoreFocus.current = false;
      setOpen(false);
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointercancel", cancel, true);
    document.addEventListener("click", click);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointercancel", cancel, true);
      document.removeEventListener("click", click);
    };
  }, [open, busy]);
  function close() {
    if (busy) return;
    restoreFocus.current = true;
    setOpen(false);
  }
  return (
    <>
      {!open && (
        <button
          ref={trigger}
          type="button"
          className="chat-compose-trigger"
          aria-controls={id}
          aria-expanded={open}
          disabled={props.disabled}
          onClick={() => setOpen(true)}
        >
          <SquarePen size={17} />
          <span>{label}</span>
          {hasDraft && <small>下書きあり</small>}
        </button>
      )}
      {open && (
        <section
          ref={panel}
          id={id}
          className="chat-composer-sheet"
          aria-labelledby={`${id}-title`}
          onKeyDown={(event) => {
            if (
              event.key === "Escape" &&
              !event.defaultPrevented &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229
            ) {
              event.preventDefault();
              close();
            }
          }}
        >
          <div className="dialog-header">
            <h3 id={`${id}-title`}>{label}</h3>
            <button
              type="button"
              className="icon-button"
              aria-label="閉じる"
              disabled={busy}
              onClick={close}
            >
              <X size={18} />
            </button>
          </div>
          <div className="chat-composer-sheet-body">
            <p className="chat-compose-destination">
              {props.project.name}
              {props.rootId && " · スレッドへの返信"}
            </p>
            <ChatComposer
              {...props}
              onBusy={setBusy}
              onPosted={async () => {
                await onPosted();
                restoreFocus.current = Boolean(
                  panel.current?.contains(document.activeElement),
                );
                setOpen(false);
              }}
            />
          </div>
        </section>
      )}
    </>
  );
}
