// A tiny stand-in for React's hooks, for screen tests with no DOM renderer.
// useState/useRef keep their values in call-order slots between renders,
// and useEffect runs after a render when its dependencies changed, with the
// previous cleanup first, as React does.
type Cleanup = (() => void) | undefined;
interface EffectSlot {
  deps: unknown[] | undefined;
  cleanup: Cleanup;
}
export const hooks = {
  slots: [] as unknown[],
  effects: new Map<number, EffectSlot>(),
  pending: [] as { index: number; run: () => Cleanup }[],
  index: 0,
  dirty: false,
  reset() {
    for (const slot of hooks.effects.values()) slot.cleanup?.();
    hooks.slots = [];
    hooks.effects = new Map();
    hooks.pending = [];
    hooks.index = 0;
    hooks.dirty = false;
  },
};

function sameDeps(a: unknown[] | undefined, b: unknown[] | undefined) {
  return !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
}

export function slotReact<T extends object>(actual: T): T {
  return {
    ...actual,
    useState: <S>(initial: S | (() => S)) => {
      const index = hooks.index++;
      if (!(index in hooks.slots))
        hooks.slots[index] =
          typeof initial === "function" ? (initial as () => S)() : initial;
      return [
        hooks.slots[index] as S,
        (next: S | ((current: S) => S)) => {
          const current = hooks.slots[index] as S;
          const value =
            typeof next === "function"
              ? (next as (current: S) => S)(current)
              : next;
          if (!Object.is(value, current)) hooks.dirty = true;
          hooks.slots[index] = value;
        },
      ];
    },
    useRef: <S>(initial: S) => {
      const index = hooks.index++;
      if (!(index in hooks.slots)) hooks.slots[index] = { current: initial };
      return hooks.slots[index] as { current: S };
    },
    useEffect: (run: () => Cleanup, deps?: unknown[]) => {
      const index = hooks.index++;
      const slot = hooks.effects.get(index);
      if (slot && sameDeps(slot.deps, deps)) return;
      hooks.pending.push({
        index,
        run: () => {
          const current = hooks.effects.get(index);
          current?.cleanup?.();
          const entry: EffectSlot = { deps, cleanup: undefined };
          hooks.effects.set(index, entry);
          entry.cleanup = run();
          return entry.cleanup;
        },
      });
      hooks.effects.set(index, { deps, cleanup: slot?.cleanup });
    },
  } as T;
}

export function runEffects() {
  const queue = hooks.pending;
  hooks.pending = [];
  for (const effect of queue) effect.run();
  return queue.length > 0;
}
