import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  PeekTaskList,
  ScrollPeek,
} from "../apps/native/src/components/ScrollPeek";
import { AppThemeProvider } from "../apps/native/src/lib/theme";
import {
  COLLAPSED_LIMIT,
  MIN_THUMB_HEIGHT,
  nextLimit,
} from "../apps/native/src/lib/view-limit";

interface Responder {
  onPanResponderGrant: () => void;
  onPanResponderRelease: () => void;
  onPanResponderTerminate: () => void;
}
const { responders, hold, styles } = vi.hoisted(() => ({
  responders: [] as Responder[],
  hold: vi.fn(),
  // Each View's style, flattened, by its testID.
  styles: new Map<string, Record<string, unknown>>(),
}));
vi.mock("react-native", () => {
  const flatten = (style: unknown): Record<string, unknown> =>
    Array.isArray(style)
      ? Object.assign({}, ...style.map(flatten))
      : style && typeof style === "object"
        ? (style as Record<string, unknown>)
        : {};
  const View = ({
    children,
    testID,
    style,
  }: {
    children?: ReactNode;
    testID?: string;
    style?: unknown;
  }) => {
    if (testID) styles.set(testID, flatten(style));
    return createElement("div", { "data-testid": testID }, children);
  };
  class Value {
    constructor(public value: number) {}
    setValue(next: number) {
      this.value = next;
    }
  }
  return {
    View,
    Animated: { View, Value, multiply: () => new Value(0) },
    PanResponder: {
      create: (config: Responder) => {
        responders.push(config);
        return { panHandlers: {} };
      },
    },
    StyleSheet: { create: <T>(styles: T) => styles },
    useColorScheme: () => "light",
  };
});
vi.mock("../apps/native/src/components/MobileDrag", () => ({
  usePageScrollHold: () => hold,
}));

const tasks = Array.from({ length: 10 }, (_, index) => ({
  id: `task-${index + 1}`,
}));
function render(items: { id: string }[], limit: number) {
  return renderToStaticMarkup(
    createElement(
      AppThemeProvider,
      { mode: "light" },
      createElement(PeekTaskList<{ id: string }>, {
        items,
        limit,
        renderItem: (item) => createElement("p", {}, item.id),
      }),
    ),
  );
}
const shown = (html: string) => html.match(/<p>task-\d+<\/p>/g)?.length ?? 0;

describe("collapsed view task list", () => {
  it("shows three tasks with the knob gutter until the window is measured", () => {
    const html = render(tasks, COLLAPSED_LIMIT);
    expect(shown(html)).toBe(3);
    expect(html).toContain('data-testid="scroll-peek-knob"');
  });
  it("shows every task without a knob once expanded", () => {
    const html = render(tasks, nextLimit(COLLAPSED_LIMIT));
    expect(shown(html)).toBe(10);
    expect(html).not.toContain("scroll-peek-knob");
  });
  it("draws the knob as a raised grip with ridges to hold", () => {
    const source = readFileSync(
      "apps/native/src/components/ScrollPeek.tsx",
      "utf8",
    );
    expect(source).toContain("GRIP_RIDGES.map((ridge)");
    expect(source).toContain('testID="scroll-peek-thumb"');
    // Wide enough to see and to put a finger on, not a thin scrollbar.
    expect(source).toMatch(/thumb: \{[^}]*width: 22,/);
    expect(MIN_THUMB_HEIGHT).toBeGreaterThanOrEqual(44);
  });
  it("needs no knob when nothing is hidden", () => {
    const html = render(tasks.slice(0, 3), COLLAPSED_LIMIT);
    expect(shown(html)).toBe(3);
    expect(html).not.toContain("scroll-peek-knob");
  });
});

describe("windows and columns in a row of views (landscape phones)", () => {
  // Yoga skips flexBasis when it measures a view whose parent has no height
  // yet (a row of views being sized): a window that filled its row was then
  // as tall as every task, made the row that tall, and lost its knob.
  it("sizes a filling window by its height, not by flexBasis", () => {
    styles.clear();
    renderToStaticMarkup(
      createElement(
        AppThemeProvider,
        { mode: "light" },
        createElement(ScrollPeek, {
          enabled: true,
          height: 120,
          fill: true,
          children: "tasks",
        }),
      ),
    );
    const frame = styles.get("scroll-peek-frame");
    // Never taller than its tasks (nothing measured yet: the three-task height).
    expect(frame).toMatchObject({
      height: 120,
      flexGrow: 1,
      minHeight: 120,
      maxHeight: 120,
    });
    expect(frame).not.toHaveProperty("flexBasis");
    expect(frame).not.toHaveProperty("flex");
    // The window beside the knob shrinks to the width left to it, whatever
    // the tasks' own width (`flex: 1` would not shrink).
    const window = styles.get("scroll-peek-window");
    expect(window).toMatchObject({
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 0,
      minWidth: 0,
    });
    expect(window).not.toHaveProperty("flex");
  });
  // `flex: 1` does not shrink in React Native, so a column measured by its
  // content pushed the next columns out of a full-width board.
  it("lets columns side by side shrink to share the board", () => {
    const source = readFileSync(
      "apps/native/src/components/TaskView.tsx",
      "utf8",
    );
    const columnInRow = source.match(/columnInRow: \{([^}]*)\}/)?.[1] ?? "";
    expect(columnInRow).toMatch(/flexGrow: 1/);
    expect(columnInRow).toMatch(/flexShrink: 1/);
    expect(columnInRow).toMatch(/minWidth: 0/);
    expect(columnInRow).toMatch(/flexBasis: 0/);
    expect(columnInRow).not.toMatch(/\bflex\s*:/);
  });
  // Once the board is measured, every column gets the same width outright, so
  // a column's tasks never decide how wide it is.
  it("gives columns side by side the board's width in equal parts", () => {
    const source = readFileSync(
      "apps/native/src/components/TaskView.tsx",
      "utf8",
    );
    expect(source).toMatch(
      /setBoardWidth\(event\.nativeEvent\.layout\.width\)/,
    );
    expect(source).toMatch(
      /boardColumnWidth\(boardWidth, boardStatuses\.length, BOARD_GAP\)/,
    );
    expect(source).toMatch(
      /\{ width: columnWidth, flexGrow: 1, flexShrink: 0 \}/,
    );
  });
});

describe("view scroll knob hold", () => {
  it("holds the page once per touch and lets go exactly once", () => {
    responders.length = 0;
    hold.mockClear();
    renderToStaticMarkup(
      createElement(
        AppThemeProvider,
        { mode: "light" },
        createElement(ScrollPeek, {
          enabled: true,
          height: 120,
          children: "tasks",
        }),
      ),
    );
    const knob = responders.at(-1);
    if (!knob) throw new Error("the knob responder was not created");
    knob.onPanResponderGrant();
    knob.onPanResponderGrant();
    expect(hold.mock.calls).toEqual([[true]]);
    knob.onPanResponderRelease();
    knob.onPanResponderTerminate();
    expect(hold.mock.calls).toEqual([[true], [false]]);
  });
});
