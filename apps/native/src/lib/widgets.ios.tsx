import { HStack, Text, VStack } from "@expo/ui/swift-ui";
import {
  background,
  clipShape,
  containerBackground,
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
  widgetTimeline,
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
          staleAt: 0,
          staleLabel: "",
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
    // Same palette as the Android widget (KotosetoGlanceModule.widgetPalette):
    // the app theme wins, and "system" follows the home screen's scheme.
    const dark =
      snapshot.theme === "dark" ||
      (snapshot.theme !== "light" && environment.colorScheme === "dark");
    const colors = dark
      ? {
          ink: "#edf0ff",
          muted: "#b3bedb",
          faded: "#73809d",
          primary: "#b4a1ff",
          cell: "#30364d",
          today: "#6b559e",
          background: "#252a3c",
        }
      : {
          ink: "#29334f",
          muted: "#59647e",
          faded: "#9395a9",
          primary: "#725bd4",
          cell: "#f1eff6",
          today: "#d8c8ff",
          background: "#e9e6f0",
        };
    const weeks = Array.from(
      { length: (current?.days.length ?? 0) / 7 },
      (_, index) => current?.days.slice(index * 7, index * 7 + 7) ?? [],
    );
    return (
      <VStack
        spacing={7}
        modifiers={[
          widgetURL(`kotoseto:///widgets?slot=${number}`),
          containerBackground(colors.background, "widget"),
        ]}
      >
        <Text
          modifiers={[
            font({ weight: "bold", size: 16 }),
            foregroundStyle(colors.ink),
          ]}
        >
          {calendar
            ? current.monthLabel
            : valid
              ? (current?.title ?? "コトセト")
              : "コトセト"}
        </Text>
        {calendar && environment.widgetFamily !== "systemLarge" && (
          <Text modifiers={[foregroundStyle(colors.ink)]}>
            カレンダーは大きいサイズで追加してください
          </Text>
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
                    foregroundStyle(colors.muted),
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
                        foregroundStyle(
                          day.inMonth ? colors.ink : colors.faded,
                        ),
                        background(day.isToday ? colors.today : colors.cell),
                        clipShape("circle"),
                      ]}
                    >
                      {day.label}
                    </Text>
                    <Text
                      modifiers={[
                        font({ size: 7 }),
                        foregroundStyle(colors.primary),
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
        {valid && !calendar && rows[0] && (
          <Text modifiers={[foregroundStyle(colors.ink)]}>{rows[0]}</Text>
        )}
        {valid && !calendar && rows[1] && (
          <Text modifiers={[foregroundStyle(colors.ink)]}>{rows[1]}</Text>
        )}
        {valid &&
          !calendar &&
          rows[2] &&
          environment.widgetFamily !== "systemSmall" && (
            <Text modifiers={[foregroundStyle(colors.ink)]}>{rows[2]}</Text>
          )}
        {(!valid || (!calendar && !rows.length)) && (
          <Text modifiers={[foregroundStyle(colors.muted)]}>
            {!valid
              ? "アプリを開いて同期してください"
              : memos
                ? "メモはありません"
                : "表示するタスクはありません"}
          </Text>
        )}
        {valid && snapshot.staleLabel && (!calendar || weeks.length > 0) && (
          <Text modifiers={[font({ size: 10 }), foregroundStyle(colors.muted)]}>
            {snapshot.staleLabel}
          </Text>
        )}
      </VStack>
    );
  },
);

// expo-widgets stores props in App Group UserDefaults, which cannot hold null:
// one null makes the whole timeline write throw and the widget stays empty.
// Drop null and undefined fields; the widget reads a missing field the same way.
// The payload is JSON-like (plain objects, arrays, strings, numbers, booleans).
function withoutNulls<T>(value: T): T {
  if (Array.isArray(value))
    return value
      .filter((item) => item !== null && item !== undefined)
      .map(withoutNulls) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== null && item !== undefined)
        .map(([key, item]) => [key, withoutNulls(item)]),
    ) as T;
  return value;
}

export async function publishWidgets(data: WidgetRead) {
  KotosetoWidget.updateTimeline(
    widgetTimeline(widgetPayload(data), Date.now()).map((entry) => ({
      date: entry.date,
      props: withoutNulls(entry.props),
    })),
  );
}

export async function clearWidgets() {
  KotosetoWidget.updateSnapshot(emptyWidgetPayload());
}

export async function requestAddWidget(_slot: number): Promise<boolean> {
  return false;
}

// The iOS widget does not refresh itself, so it is given no key.
export async function renewWidgetKey(_userId: string, _loginId: string) {}

const session = createWidgetSession(publishWidgets, clearWidgets);
export const publishUserWidgets = session.publish;
export const clearUserWidgets = session.clear;
export const loseUserWidgetsLogin = session.loseLogin;
export const reconcileUserWidgets = session.reconcile;
