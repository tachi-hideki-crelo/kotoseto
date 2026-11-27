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
const { responders, hold } = vi.hoisted(() => ({
  responders: [] as Responder[],
  hold: vi.fn(),
}));
vi.mock("react-native", () => {
  const View = ({
    children,
    testID,
  }: {
    children?: ReactNode;
    testID?: string;
  }) => createElement("div", { "data-testid": testID }, children);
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
    const source = readFileSync(
      "apps/native/src/components/ScrollPeek.tsx",
      "utf8",
    );
    expect(source).not.toMatch(/flexBasis: height/);
    expect(source).toMatch(
      /fills\s*\?\s*\{[^}]*\n\s*height,\n\s*flexGrow: 1,\n\s*minHeight: height,/,
    );
  });
  // `flex: 1` does not shrink in React Native, so a column measured by its
  // content pushed the next columns out of a full-width board.
  it("lets columns side by side shrink to share the board", () => {
    const source = readFileSync(
      "apps/native/src/components/TaskView.tsx",
      "utf8",
    );
    expect(source).toMatch(
      /columnInRow: \{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 \}/,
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
