import type { Snapshot } from "@taskroom/shared";
import { ChevronRight, MessageSquare } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { ProjectDot } from "./common";
export default function ChatProjects({
  snapshot,
  onSelect,
  selectedProjectId,
}: {
  snapshot: Snapshot;
  onSelect: (id: string) => void;
  selectedProjectId?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const container = list.current;
    if (!container || !selectedProjectId) return;
    function revealSelected() {
      const option = container?.querySelector<HTMLElement>(
        '[aria-current="page"]',
      );
      if (!container || !option) return;
      const bounds = container.getBoundingClientRect(),
        selected = option.getBoundingClientRect();
      container.scrollBy({
        left:
          selected.left < bounds.left
            ? selected.left - bounds.left
            : Math.max(0, selected.right - bounds.right),
        top:
          selected.top < bounds.top
            ? selected.top - bounds.top
            : Math.max(0, selected.bottom - bounds.bottom),
      });
    }
    revealSelected();
    const observer = new ResizeObserver(revealSelected);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selectedProjectId]);
  return (
    <section
      className="chat-project-picker"
      aria-label="プロジェクトのチャット"
    >
      <div className="chat-project-heading">
        <MessageSquare size={22} />
        <div>
          <h2>プロジェクト</h2>
          {!selectedProjectId && (
            <p>会話を開くプロジェクトを選んでください。</p>
          )}
        </div>
      </div>
      {snapshot.projects.length === 0 ? (
        <p className="form-hint">参加しているプロジェクトはありません。</p>
      ) : (
        <div ref={list} className="chat-project-list">
          {snapshot.projects.map((project) => {
            const unread = snapshot.chatStates?.[project.id]?.unread ?? 0;
            return (
              <button
                type="button"
                className={`chat-project-option ${project.id === selectedProjectId ? "is-selected" : ""}`}
                key={project.id}
                aria-label={`${project.name}のチャット${unread ? `、未読${unread}件` : ""}`}
                aria-current={
                  project.id === selectedProjectId ? "page" : undefined
                }
                onClick={() => onSelect(project.id)}
              >
                <ProjectDot color={project.color} emoji={project.emoji} />
                <span>
                  <strong>{project.name}</strong>
                  {!selectedProjectId && project.description && (
                    <small className="chat-project-description">
                      {project.description}
                    </small>
                  )}
                </span>
                {unread > 0 && (
                  <span className="unread-badge">
                    {unread}
                    <span className="visually-hidden">件の未読</span>
                  </span>
                )}
                <ChevronRight size={18} />
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
