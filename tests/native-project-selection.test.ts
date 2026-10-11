import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectSelector } from "../apps/native/src/components/ProjectSelector";
import { HOME_MODES, type HomeMode } from "../apps/native/src/lib/home-link";
import {
  DEFAULT_LAYOUT,
  filterTasks,
  type Project,
  type Task,
} from "../packages/shared/src";

interface ButtonProps {
  children?: ReactNode;
  accessibilityLabel: string;
  accessibilityState?: { selected?: boolean; disabled?: boolean };
  disabled?: boolean;
  onPress: () => void;
}
const { buttons } = vi.hoisted(() => ({
  buttons: new Map<string, ButtonProps>(),
}));
// Keep the real selector, React hooks and theme. Only native host rendering
// is replaced, so the test can exercise labels, selection and press callbacks.
vi.mock("react-native", () => ({
  Pressable: (props: ButtonProps) => {
    buttons.set(props.accessibilityLabel, props);
    return createElement(
      "button",
      {
        type: "button",
        "aria-label": props.accessibilityLabel,
        "aria-pressed": props.accessibilityState?.selected,
        disabled: props.disabled,
      },
      props.children,
    );
  },
  ScrollView: ({ children }: { children?: ReactNode }) =>
    createElement("section", {}, children),
  View: ({ children }: { children?: ReactNode }) =>
    createElement("div", {}, children),
  Text: ({ children }: { children?: ReactNode }) =>
    createElement("span", {}, children),
  StyleSheet: { create: <T>(styles: T) => styles },
  useColorScheme: () => "light",
}));

const projects: Project[] = [
  {
    id: "project-a",
    workspaceId: "workspace-main",
    name: "制作",
    description: "",
    color: "#62866b",
    emoji: "🎨",
    role: "admin",
    createdAt: "2026-10-01T00:00:00Z",
  },
  {
    id: "project-b",
    workspaceId: "workspace-main",
    name: "確認",
    description: "",
    color: "#d47762",
    emoji: null,
    role: "member",
    createdAt: "2026-10-01T00:00:00Z",
  },
];
const tasks: Task[] = projects.map((project) => ({
  id: `task-${project.id}`,
  projectId: project.id,
  title: `${project.name}のタスク`,
  description: "",
  status: "todo",
  priority: "none",
  assigneeId: null,
  startDate: null,
  startAt: null,
  dueDate: null,
  dueAt: null,
  sourceMessageId: null,
  version: 1,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
  completedAt: null,
}));
const defaults = {
  mode: "page" as HomeMode,
  projects,
  selectedId: null,
  disabled: false,
  canCreate: true,
  onSelect: vi.fn(),
  onCreate: vi.fn(),
};
function render(patch: Partial<Parameters<typeof ProjectSelector>[0]> = {}) {
  buttons.clear();
  return renderToStaticMarkup(
    createElement(ProjectSelector, { ...defaults, ...patch }),
  );
}
beforeEach(() => {
  vi.clearAllMocks();
});

describe("native project selection", () => {
  it("exposes all participating projects and creation on the initial task-view page", () => {
    const html = render();
    expect(html).toContain("制作");
    expect(html).toContain("確認");
    expect(html).toContain("すべて");
    expect(
      buttons.get("すべてのプロジェクトを選択")?.accessibilityState,
    ).toMatchObject({ selected: true });
    expect(buttons.get("制作を選択")?.disabled).toBe(false);
    expect(buttons.get("確認を選択")?.disabled).toBe(false);
    buttons.get("プロジェクトを作成")?.onPress();
    expect(defaults.onCreate).toHaveBeenCalledOnce();
  });
  it.each(HOME_MODES.filter((mode) => mode !== "page" && mode !== "chat"))(
    "keeps project selection available in %s",
    (mode) => {
      render({ mode });
      expect(buttons.has("制作を選択")).toBe(true);
      expect(buttons.has("確認を選択")).toBe(true);
    },
  );
  it("switches the selected task scope and returns to all projects without changing shared tasks", () => {
    let selectedId: string | null = null;
    const onSelect = (id: string | null) => {
      selectedId = id;
    };
    render({ onSelect });
    buttons.get("確認を選択")?.onPress();
    expect(selectedId).toBe("project-b");
    expect(
      filterTasks(
        tasks,
        { ...DEFAULT_LAYOUT.views[0], projectId: selectedId },
        "owner",
      ).map((task) => task.id),
    ).toEqual(["task-project-b"]);
    render({ mode: "calendar", selectedId, onSelect });
    expect(buttons.get("確認を選択")?.accessibilityState?.selected).toBe(true);
    buttons.get("すべてのプロジェクトを選択")?.onPress();
    expect(selectedId).toBeNull();
    expect(filterTasks(tasks, DEFAULT_LAYOUT.views[0], "owner")).toHaveLength(
      2,
    );
    expect(tasks).toHaveLength(2);
  });
  it("allows offline project viewing while keeping creation disabled", () => {
    render({ canCreate: false });
    expect(buttons.get("プロジェクトを作成")?.disabled).toBe(true);
    expect(buttons.get("確認を選択")?.disabled).toBe(false);
    buttons.get("確認を選択")?.onPress();
    expect(defaults.onSelect).toHaveBeenCalledWith("project-b");
  });
  it("keeps creation accessible when there are no participating projects", () => {
    render({ projects: [] });
    expect([...buttons.keys()]).toEqual([
      "すべてのプロジェクトを選択",
      "プロジェクトを作成",
    ]);
    expect(buttons.get("プロジェクトを作成")?.disabled).toBe(false);
  });
  it("prevents project changes while a chat attachment is uploading", () => {
    render({ disabled: true });
    expect([...buttons.values()].every((button) => button.disabled)).toBe(true);
  });
  it("leaves chat project selection to the existing unread-aware picker", () => {
    expect(render({ mode: "chat" })).toBe("");
    expect(buttons.size).toBe(0);
  });
});
