import type { Snapshot } from "@taskroom/shared";
import { ChevronRight, MessageSquare } from "lucide-react";
import { ProjectDot } from "./common";
export default function ChatProjects({
  snapshot,
  onSelect,
}: {
  snapshot: Snapshot;
  onSelect: (id: string) => void;
}) {
  return (
    <section
      className="chat-project-picker"
      aria-label="プロジェクトのチャット"
    >
      <div className="chat-project-heading">
        <MessageSquare size={22} />
        <div>
          <h2>プロジェクトのチャット</h2>
          <p>会話を開くプロジェクトを選んでください。</p>
        </div>
      </div>
      {snapshot.projects.length === 0 ? (
        <p className="form-hint">参加しているプロジェクトはありません。</p>
      ) : (
        <div className="chat-project-list">
          {snapshot.projects.map((project) => {
            const unread = snapshot.chatStates?.[project.id]?.unread ?? 0;
            return (
              <button
                type="button"
                className="chat-project-option"
                key={project.id}
                aria-label={`${project.name}のチャット${unread ? `、未読${unread}件` : ""}`}
                onClick={() => onSelect(project.id)}
              >
                <ProjectDot color={project.color} emoji={project.emoji} />
                <span>
                  <strong>{project.name}</strong>
                  {project.description && (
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
