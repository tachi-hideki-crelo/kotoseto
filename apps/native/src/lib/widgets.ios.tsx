import { HStack, Text, VStack } from "@expo/ui/swift-ui";
import { font, foregroundStyle, widgetURL } from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";
import { createWidgetSession } from "./widget-session";
import {
  emptyWidgetPayload,
  type WidgetPayload,
  type WidgetRead,
  widgetPayload,
} from "./widgets-data";

const KotosetoWidget = createWidget<WidgetPayload, { slot: string }>(
  "KotosetoWidget",
  (props: WidgetPayload, environment: WidgetEnvironment<{ slot: string }>) => {
    "widget";
    // WidgetKit can render a placeholder before the first timeline is saved.
    const snapshot: WidgetPayload = Array.isArray(props?.slots)
      ? props
      : { updatedAt: "", updatedLabel: "", expiresAt: 0, slots: [] };
    const number =
      ["slotOne", "slotTwo", "slotThree", "slotFour"].indexOf(
        environment.configuration?.slot ?? "slotOne",
      ) + 1;
    const current = snapshot.slots.find((item) => item.slot === number);
    const valid = snapshot.expiresAt > Date.now();
    return (
      <VStack
        spacing={7}
        modifiers={[widgetURL(`kotoseto:///widgets?slot=${number}`)]}
      >
        <Text
          modifiers={[
            font({ weight: "bold", size: 16 }),
            foregroundStyle("#30473d"),
          ]}
        >
          {valid ? (current?.title ?? "コトセト") : "コトセト"}
        </Text>
        {valid && current?.kind === "calendar" && (
          <HStack spacing={4}>
            {current.days
              .slice(0, environment.widgetFamily === "systemSmall" ? 3 : 7)
              .map((day) => (
                <VStack key={day.label} spacing={2}>
                  <Text modifiers={[font({ size: 9 })]}>{day.label}</Text>
                  <Text modifiers={[font({ weight: "bold", size: 12 })]}>
                    {String(day.count)}
                  </Text>
                </VStack>
              ))}
          </HStack>
        )}
        {valid && current?.tasks[0] && <Text>{current.tasks[0].title}</Text>}
        {valid && current?.tasks[1] && <Text>{current.tasks[1].title}</Text>}
        {valid &&
          current?.tasks[2] &&
          environment.widgetFamily !== "systemSmall" && (
            <Text>{current.tasks[2].title}</Text>
          )}
        {(!valid || !current?.tasks.length) && (
          <Text>
            {valid
              ? "表示するタスクはありません"
              : "アプリを開いて同期してください"}
          </Text>
        )}
        <Text modifiers={[font({ size: 10 }), foregroundStyle("#6d776f")]}>
          {valid ? `更新 ${snapshot.updatedLabel}` : ""}
        </Text>
      </VStack>
    );
  },
);

export async function publishWidgets(data: WidgetRead) {
  const payload = widgetPayload(data);
  KotosetoWidget.updateTimeline([
    { date: new Date(), props: payload },
    { date: new Date(payload.expiresAt), props: emptyWidgetPayload() },
  ]);
}

export async function clearWidgets() {
  KotosetoWidget.updateSnapshot(emptyWidgetPayload());
}

const session = createWidgetSession(publishWidgets, clearWidgets);
export const publishUserWidgets = session.publish;
export const clearUserWidgets = session.clear;
export const reconcileUserWidgets = session.reconcile;
