import { type PlanLimitErrorData, planLimitErrorData } from "@taskroom/shared";
import { useCallback, useEffect, useRef, useState } from "react";

const listeners = new Set<(data: PlanLimitErrorData) => void>();

/** Calls `listener` for each refused action that hit a plan limit. */
export function onPlanLimit(
  listener: (data: PlanLimitErrorData) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Passes a failed request on to the listeners when a plan limit caused it. */
export function reportPlanLimit(error: unknown): void {
  const data = planLimitErrorData(error);
  if (data) for (const listener of listeners) listener(data);
}

/**
 * Scrolls a refusal's message into view. The prompt does not say what was
 * refused, so its reason must not stay below the fold of a long dialog. Pass
 * every error of the action: other errors leave the scroll position alone.
 */
export function useRevealPlanLimit<T extends HTMLElement>() {
  const message = useRef<T>(null);
  const [refusal, setRefusal] = useState<PlanLimitErrorData | null>(null);
  useEffect(() => {
    if (refusal) message.current?.scrollIntoView({ block: "nearest" });
  }, [refusal]);
  const reveal = useCallback(
    (error: unknown) => setRefusal(planLimitErrorData(error)),
    [],
  );
  return [message, reveal] as const;
}
