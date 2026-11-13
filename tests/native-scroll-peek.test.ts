import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PeekTaskList } from "../apps/native/src/components/ScrollPeek";
import { AppThemeProvider } from "../apps/native/src/lib/theme";
import { COLLAPSED_LIMIT, nextLimit } from "../apps/native/src/lib/view-limit";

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
    PanResponder: { create: () => ({ panHandlers: {} }) },
    StyleSheet: { create: <T>(styles: T) => styles },
    useColorScheme: () => "light",
  };
});
vi.mock("../apps/native/src/components/MobileDrag", () => ({
  usePageScrollHold: () => () => {},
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
  it("needs no knob when nothing is hidden", () => {
    const html = render(tasks.slice(0, 3), COLLAPSED_LIMIT);
    expect(shown(html)).toBe(3);
    expect(html).not.toContain("scroll-peek-knob");
  });
});
