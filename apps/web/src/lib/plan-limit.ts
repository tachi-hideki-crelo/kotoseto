import { type PlanLimitErrorData, planLimitErrorData } from "@taskroom/shared";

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
