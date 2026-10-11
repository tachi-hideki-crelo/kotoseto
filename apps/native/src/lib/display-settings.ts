import { SUMMARY_CARD_IDS, type SummaryCard } from "@taskroom/shared";

export function moveSummaryCard(
  cards: SummaryCard[],
  id: SummaryCard,
  offset: -1 | 1,
) {
  const index = cards.indexOf(id),
    destination = index + offset;
  if (index < 0 || destination < 0 || destination >= cards.length) return cards;
  const next = [...cards];
  next.splice(index, 1);
  next.splice(destination, 0, id);
  return next;
}
export function toggleSummaryCard(cards: SummaryCard[], id: SummaryCard) {
  return cards.includes(id)
    ? cards.filter((card) => card !== id)
    : [...cards, id];
}
export function summarySettingsOrder(cards: SummaryCard[]) {
  return [
    ...cards,
    ...SUMMARY_CARD_IDS.filter((card) => !cards.includes(card)),
  ];
}
