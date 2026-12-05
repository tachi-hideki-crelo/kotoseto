import { type WelcomeCard, welcomeCards } from "@taskroom/shared";
import { Button } from "@taskroom/ui/components/button";
import { FolderPlus, LayoutGrid, MessagesSquare, Sparkles } from "lucide-react";
import { useState } from "react";
import { Modal } from "./common";

export type WelcomeCloseReason = "skip" | "done" | "create";

const ICONS: Record<WelcomeCard["id"], typeof Sparkles> = {
  welcome: Sparkles,
  projects: FolderPlus,
  tasks: LayoutGrid,
  chat: MessagesSquare,
};

/**
 * The first-run guide: four cards paged with 次へ / 戻る. Every way out
 * (スキップ, the close button, Esc, the last card's buttons) calls onClose
 * once; "create" asks the caller to open the new project dialog.
 */
export function WelcomeGuide({
  hasProjects,
  onClose,
  initialIndex = 0,
}: {
  // Read on every render so the last card follows projects that arrive while
  // the guide is open (for example an invitation accepted elsewhere).
  hasProjects: boolean;
  onClose: (reason: WelcomeCloseReason) => void;
  initialIndex?: number;
}) {
  const cards = welcomeCards("web");
  const [index, setIndex] = useState(initialIndex);
  const card = cards[index];
  const Icon = ICONS[card.id];
  const last = index === cards.length - 1;
  return (
    <Modal
      title="はじめての方へ"
      closeOnBackdrop={false}
      onClose={() => onClose("skip")}
    >
      <div className="modal-body welcome-guide">
        <div className="welcome-guide-card" aria-live="polite">
          <span className="welcome-guide-icon">
            <Icon size={30} aria-hidden />
          </span>
          <h3 className="welcome-guide-title">{card.title}</h3>
          {card.body.map((line) => (
            <p key={line} className="welcome-guide-text">
              {line}
            </p>
          ))}
        </div>
        <div className="welcome-guide-progress">
          <span className="welcome-guide-dots" aria-hidden>
            {cards.map((item, i) => (
              <span
                key={item.id}
                className={`welcome-guide-dot${i === index ? " active" : ""}`}
              />
            ))}
          </span>
          <span>
            {index + 1} / {cards.length}
          </span>
        </div>
        <div className="welcome-guide-actions">
          {last ? (
            !hasProjects && (
              <Button variant="ghost" onClick={() => onClose("done")}>
                あとで
              </Button>
            )
          ) : (
            <Button variant="ghost" onClick={() => onClose("skip")}>
              スキップ
            </Button>
          )}
          <span className="welcome-guide-spacer" />
          {index > 0 && (
            <Button variant="outline" onClick={() => setIndex(index - 1)}>
              戻る
            </Button>
          )}
          {/* Distinct keys so focus on 次へ is not carried onto the last
              card's button, which a repeated Enter would then press. */}
          {!last ? (
            <Button key="next" onClick={() => setIndex(index + 1)}>
              次へ
            </Button>
          ) : hasProjects ? (
            <Button key="start" onClick={() => onClose("done")}>
              はじめる
            </Button>
          ) : (
            <Button key="create" onClick={() => onClose("create")}>
              プロジェクトを作成
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
