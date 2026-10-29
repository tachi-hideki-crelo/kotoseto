import { HStack, Text, VStack } from "@expo/ui/swift-ui";
import {
  background,
  clipShape,
  font,
  foregroundStyle,
  frame,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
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
      : {
          updatedAt: "",
          theme: "system",
          hideCompleted: false,
          updatedLabel: "",
          expiresAt: 0,
          slots: [],
        };
    const number =
      ["slotOne", "slotTwo", "slotThree", "slotFour"].indexOf(
        environment.configuration?.slot ?? "slotOne",
      ) + 1;
    const current = snapshot.slots.find((item) => item.slot === number);
    const valid = snapshot.expiresAt > Date.now();
    const calendar = valid && current?.kind === "calendar";
    // A memo widget lists memo titles where a task widget lists task titles.
    const memos = current?.kind === "notes";
    const rows =
      (memos
        ? current?.notes?.map((note) => note.title)
        : current?.tasks.map((task) => task.title)) ?? [];
    const weeks = Array.from(
      { length: (current?.days.length ?? 0) / 7 },
      (_, index) => current?.days.slice(index * 7, index * 7 + 7) ?? [],
    );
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
          {calendar
            ? current.monthLabel
            : valid
              ? (current?.title ?? "コトセト")
              : "コトセト"}
        </Text>
        {calendar && environment.widgetFamily !== "systemLarge" && (
          <Text>カレンダーは大きいサイズで追加してください</Text>
        )}
        {calendar && environment.widgetFamily === "systemLarge" && (
          <VStack spacing={3}>
            <HStack spacing={0}>
              {["月", "火", "水", "木", "金", "土", "日"].map((label) => (
                <Text
                  key={label}
                  modifiers={[
                    frame({ width: 38, height: 20 }),
                    font({ size: 10 }),
                    foregroundStyle("#59647e"),
                  ]}
                >
                  {label}
                </Text>
              ))}
            </HStack>
            {weeks.map((week) => (
              <HStack key={week[0].date} spacing={0}>
                {week.map((day) => (
                  <VStack
                    key={day.date}
                    spacing={1}
                    modifiers={[frame({ width: 38, height: 36 })]}
                  >
                    <Text
                      modifiers={[
                        frame({ width: 24, height: 24 }),
                        font({ size: 12 }),
                        foregroundStyle(day.inMonth ? "#29334f" : "#9395a9"),
                        background(day.isToday ? "#d8c8ff" : "#faf8ff"),
                        clipShape("circle"),
                      ]}
                    >
                      {day.label}
                    </Text>
                    <Text
                      modifiers={[
                        font({ size: 7 }),
                        foregroundStyle("#7558cf"),
                      ]}
                    >
                      {day.count > 0 ? "●" : " "}
                    </Text>
                  </VStack>
                ))}
              </HStack>
            ))}
          </VStack>
        )}
        {valid && !calendar && rows[0] && <Text>{rows[0]}</Text>}
        {valid && !calendar && rows[1] && <Text>{rows[1]}</Text>}
        {valid &&
          !calendar &&
          rows[2] &&
          environment.widgetFamily !== "systemSmall" && <Text>{rows[2]}</Text>}
        {(!valid || (!calendar && !rows.length)) && (
          <Text>
            {!valid
              ? "アプリを開いて同期してください"
              : memos
                ? "メモはありません"
                : "表示するタスクはありません"}
          </Text>
        )}
      </VStack>
    );
  },
);

// expo-widgets stores props in App Group UserDefaults, which cannot hold null:
// one null makes the whole timeline write throw and the widget stays empty.
// Drop null fields; the widget reads a missing field the same way.
function withoutNulls<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutNulls) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== null)
        .map(([key, item]) => [key, withoutNulls(item)]),
    ) as T;
  return value;
}

export async function publishWidgets(data: WidgetRead) {
  const payload = widgetPayload(data);
  KotosetoWidget.updateTimeline([
    { date: new Date(), props: withoutNulls(payload) },
    { date: new Date(payload.expiresAt), props: emptyWidgetPayload() },
  ]);
}

export async function clearWidgets() {
  KotosetoWidget.updateSnapshot(emptyWidgetPayload());
}

export async function requestAddWidget(_slot: number): Promise<boolean> {
  return false;
}

const session = createWidgetSession(publishWidgets, clearWidgets);
export const publishUserWidgets = session.publish;
export const clearUserWidgets = session.clear;
export const reconcileUserWidgets = session.reconcile;
