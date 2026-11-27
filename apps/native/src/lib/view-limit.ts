// ビュー内に最初に表示するタスク数。続きは「さらに表示」で同じビューの中に広げるか、
// 右側のツマミで、しまったままビューの中をスクロールして見る。
export const COLLAPSED_LIMIT = 3;
// 「さらに表示」1回で広げる件数。しまった状態のスクロールで見られる件数も同じ。
export const EXPANDED_STEP = 40;

export function nextLimit(limit: number): number {
  return limit <= COLLAPSED_LIMIT ? EXPANDED_STEP : limit + EXPANDED_STEP;
}

export function remainingCount(total: number, limit: number): number {
  return Math.max(0, total - limit);
}

export function isExpanded(limit: number): boolean {
  return limit > COLLAPSED_LIMIT;
}

// しまった状態で、ビューの中をツマミでスクロールさせるか。
export function canPeekScroll(total: number, limit: number): boolean {
  return !isExpanded(limit) && total > COLLAPSED_LIMIT;
}

// ツマミの最小の高さ。指で押さえやすく、見失わない大きさにする。
export const MIN_THUMB_HEIGHT = 44;

export function maxScrollOffset(windowHeight: number, contentHeight: number) {
  return Math.max(0, contentHeight - windowHeight);
}

// 見えている割合に合わせたツマミの高さ。
export function thumbHeight(windowHeight: number, contentHeight: number) {
  if (windowHeight <= 0) return 0;
  if (contentHeight <= windowHeight) return windowHeight;
  return Math.min(
    windowHeight,
    Math.max(MIN_THUMB_HEIGHT, (windowHeight * windowHeight) / contentHeight),
  );
}

function clamp(value: number, max: number) {
  return Math.max(0, Math.min(max, value));
}

// ツマミを dy だけ動かしたときの、中身のスクロール位置。ツマミは指に付いて動く。
export function offsetForThumbDrag(
  startOffset: number,
  dy: number,
  windowHeight: number,
  contentHeight: number,
) {
  const max = maxScrollOffset(windowHeight, contentHeight);
  const travel = windowHeight - thumbHeight(windowHeight, contentHeight);
  if (max <= 0 || travel <= 0) return 0;
  return clamp(startOffset + (dy * max) / travel, max);
}

// スクロール位置に対応する、ツマミの上端の位置。
export function thumbOffset(
  offset: number,
  windowHeight: number,
  contentHeight: number,
) {
  const max = maxScrollOffset(windowHeight, contentHeight);
  const travel = windowHeight - thumbHeight(windowHeight, contentHeight);
  if (max <= 0 || travel <= 0) return 0;
  return (clamp(offset, max) / max) * travel;
}

// ツマミを出してよい窓の高さ。余った高さまで広げる窓は、並べて測るまで高さが
// 決まらない（3 件ぶんの高さで仮に出すと、測った後に消えて一瞬ちらつく）。
export function peekWindowMeasured(
  height: number | undefined,
  fills: boolean,
  frameHeight: number | undefined,
) {
  return fills ? frameHeight : height;
}

// 余った高さまで広げた窓（ScrollPeek の fill）に、描画した分がすべて収まっていて、
// 続きを描画して窓を埋めるべきか。同じ中身の高さでは 2 度頼まない。描画し尽くして
// 中身が増えなくなったら（件数の上限、または高さの無い行）、そこで止まる。
export function fillNeedsMore(
  frameHeight: number | undefined,
  contentHeight: number,
  askedAt: number,
) {
  return (
    frameHeight !== undefined &&
    contentHeight > 0 &&
    frameHeight >= contentHeight - 1 &&
    askedAt !== contentHeight
  );
}

// しまった状態で、窓の中に最初に描画する件数（見えている 3 件を含む）。
// ツマミで終わり近くまでスクロールしたら、この件数ずつ EXPANDED_STEP まで増やす。
export const PEEK_RENDER_STEP = 10;

export function nextPeekRendered(rendered: number) {
  return Math.min(EXPANDED_STEP, rendered + PEEK_RENDER_STEP);
}

// 残りが窓 1 つぶん以下になったら、終わり近くとみなす。
export function nearScrollEnd(
  offset: number,
  windowHeight: number,
  contentHeight: number,
) {
  return maxScrollOffset(windowHeight, contentHeight) - offset <= windowHeight;
}

// 縦に積んだボードの列のうち、行の余った高さを受け取る列。タスクがいちばん多い列
// （同じ数なら先の列）。見せたいタスクがいちばん多く隠れている列にあたる。
// カードの高さは件ごとに違うが、描画前に分かるのは件数だけなので、件数で選ぶ。
export function roomiestStatus<S extends string>(
  statuses: readonly S[],
  tasks: readonly { status: string }[],
): S | undefined {
  const counts = new Map<string, number>();
  for (const task of tasks)
    counts.set(task.status, (counts.get(task.status) ?? 0) + 1);
  return statuses.reduce<S | undefined>(
    (best, status) =>
      best === undefined || (counts.get(status) ?? 0) > (counts.get(best) ?? 0)
        ? status
        : best,
    undefined,
  );
}

// 横に並べたボードの列 1 本の幅。ボードの幅を列で等分する（列の間は gap）。
// 端数は切り捨てて、合計がボードの幅を超えないようにする。測れていないあいだは 0。
export function boardColumnWidth(
  boardWidth: number,
  count: number,
  gap: number,
) {
  if (boardWidth <= 0 || count <= 0) return 0;
  return Math.max(0, Math.floor((boardWidth - gap * (count - 1)) / count));
}
