export const yen = (price: number) => `¥${price.toLocaleString("ja-JP")}`;

/** The date in Japan, as 2027年2月1日. */
export const japanDate = (date: Date) =>
  date.toLocaleDateString("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
