import type {
  readWidgetCalendar,
  readWidgetDay,
} from "@taskroom/api/widget-calendar";
import { API_ORIGIN, authClient } from "./auth";

export type WidgetDayData = Awaited<ReturnType<typeof readWidgetDay>>;
export async function fetchWidgetMonth(
  slot: number,
  month: string,
): Promise<Awaited<ReturnType<typeof readWidgetCalendar>>> {
  const cookie = await authClient.getCookie();
  const response = await fetch(
    `${API_ORIGIN}/api/native/widgets/${slot}/calendar?${new URLSearchParams({ month })}`,
    {
      headers: cookie ? { Cookie: cookie } : {},
      credentials: "omit",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok)
    throw new Error(
      response.status === 401
        ? "再ログインしてカレンダーを確認してください"
        : "カレンダーを取得できませんでした。再試行してください。",
    );
  return response.json();
}
export async function fetchWidgetDay(
  slot: number,
  date: string,
  cursor?: NonNullable<WidgetDayData["nextCursor"]>,
): Promise<WidgetDayData> {
  const query = new URLSearchParams({ date, ...cursor });
  const cookie = await authClient.getCookie();
  const response = await fetch(
    `${API_ORIGIN}/api/native/widgets/${slot}/day?${query}`,
    {
      headers: cookie ? { Cookie: cookie } : {},
      credentials: "omit",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok)
    throw new Error(
      response.status === 401
        ? "再ログインしてタスクを確認してください"
        : response.status === 403
          ? "このカレンダーのプロジェクトへアクセスできません"
          : "タスクを取得できませんでした。再試行してください。",
    );
  return response.json();
}
