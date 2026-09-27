import { readFileSync } from "node:fs";
import { transformSync } from "@babel/core";
import { expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  render: null as null | ((props: unknown, environment: unknown) => unknown),
}));

vi.mock("expo-widgets", () => ({
  createWidget: (_name: string, render: typeof fake.render) => {
    fake.render = render;
    return { updateTimeline: () => undefined, updateSnapshot: () => undefined };
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
vi.mock("@expo/ui/swift-ui", () => ({
  Text: "Text",
  HStack: "HStack",
  VStack: "VStack",
}));
vi.mock("@expo/ui/swift-ui/modifiers", () => ({
  font: () => ({}),
  foregroundStyle: () => ({}),
  widgetURL: () => ({}),
}));

it("renders the iOS widget placeholder before any timeline exists", async () => {
  await import("../apps/native/src/lib/widgets.ios");
  expect(fake.render).toBeTypeOf("function");
  const layout = fake.render?.(
    {},
    { configuration: { slot: "slotOne" }, widgetFamily: "systemSmall" },
  );
  expect(JSON.stringify(layout)).toContain("アプリを開いて同期してください");
});

function widgetFunction(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const node = value as Record<string, unknown>;
  if (node.type === "CallExpression" && Array.isArray(node.arguments)) {
    const [name, render] = node.arguments as Record<string, unknown>[];
    if (
      name?.value === "KotosetoWidget" &&
      render?.type === "TemplateLiteral" &&
      Array.isArray(render.quasis)
    ) {
      const first = render.quasis[0] as Record<string, unknown>;
      const contents = first?.value as Record<string, unknown> | undefined;
      if (typeof contents?.cooked === "string") return contents.cooked;
    }
  }
  for (const child of Object.values(node)) {
    const found = widgetFunction(child);
    if (found) return found;
  }
  return null;
}

it("renders the isolated Babel-transformed iOS placeholder", () => {
  const source = readFileSync(
    new URL("../apps/native/src/lib/widgets.ios.tsx", import.meta.url),
    "utf8",
  );
  const output = transformSync(source, {
    filename: "apps/native/src/lib/widgets.ios.tsx",
    presets: [["babel-preset-expo", { jsxImportSource: "@expo/ui/swift-ui" }]],
    configFile: false,
    ast: true,
  });
  const functionSource = widgetFunction(output?.ast);
  expect(functionSource).toBeTypeOf("string");
  if (!functionSource) throw new Error("Widget function not transformed");
  const element = (type: unknown, props: unknown) => ({ type, props });
  const modifier = () => ({});
  const render = new Function(
    "_jsx",
    "_jsxs",
    "VStack",
    "Text",
    "HStack",
    "font",
    "foregroundStyle",
    "widgetURL",
    `return (${functionSource});`,
  )(
    element,
    element,
    "VStack",
    "Text",
    "HStack",
    modifier,
    modifier,
    modifier,
  ) as (props: unknown, environment: unknown) => unknown;
  const layout = render(
    {},
    { configuration: { slot: "slotOne" }, widgetFamily: "systemSmall" },
  );
  expect(JSON.stringify(layout)).toContain("アプリを開いて同期してください");
});
