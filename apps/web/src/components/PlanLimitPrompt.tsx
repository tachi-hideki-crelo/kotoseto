import type { PlanLimitErrorData } from "@taskroom/shared";
import { Toaster } from "@taskroom/ui/components/sonner";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";

const ID = "plan-limit";
const HINTS: Record<PlanPrompt["upgrade"], string | undefined> = {
  self: "プラスにすると、上限を増やせます",
  host: "ホストがプラスにすると、上限が増えます",
  none: undefined,
};

export interface PlanPrompt {
  upgrade: PlanLimitErrorData["upgrade"];
  // Why the action was refused, when no dialog shows it.
  reason?: string;
  // Where the refused action was: a modal dialog makes the rest of the page
  // inert, so a button is only usable from inside that dialog.
  container: HTMLElement;
}

/**
 * The toast shown next to the error of an action that hit a plan limit. It has
 * its own toaster, at the top so it does not cover the error toast below.
 */
export default function PlanLimitPrompt({
  prompt,
  onOpenPlan,
  onClose,
}: {
  prompt: PlanPrompt;
  onOpenPlan: () => void;
  onClose: () => void;
}) {
  const actions = useRef({ onOpenPlan, onClose });
  actions.current = { onOpenPlan, onClose };
  useEffect(() => {
    const close = () => actions.current.onClose();
    const hint = HINTS[prompt.upgrade];
    toast(prompt.reason ?? hint, {
      id: ID,
      toasterId: ID,
      duration: 10000,
      description: prompt.reason && hint,
      action:
        prompt.upgrade === "self"
          ? {
              label: "プランを見る",
              onClick: () => {
                // This button goes away with the toast. Leave the focus in
                // the dialog, so closing the plan screen returns there.
                if (prompt.container instanceof HTMLDialogElement)
                  prompt.container
                    .querySelector("button")
                    ?.focus({ preventScroll: true });
                close();
                actions.current.onOpenPlan();
              },
            }
          : undefined,
      onDismiss: close,
      onAutoClose: close,
    });
    return () => {
      toast.dismiss(ID);
    };
  }, [prompt]);
  return createPortal(
    <Toaster
      id={ID}
      position="top-center"
      closeButton
      // The default button is too low to tap comfortably.
      toastOptions={{ actionButtonStyle: { height: 36, paddingInline: 12 } }}
      customAriaLabel="プランの案内"
    />,
    prompt.container,
  );
}
