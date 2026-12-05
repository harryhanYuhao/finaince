// Which bars are on screen, and y-axis ranges re-based at the first of them (spike-notes 9.4).
// Kept free of KLineChart imports so it can be unit-tested.

/** KLineChart's `getVisibleRange()`: `from`/`to` include a buffer of off-screen bars, `realFrom`/`realTo` don't. */
export interface VisibleRangeLike {
  realFrom: number;
  realTo: number;
}

/**
 * Data indices of the first and last bar on screen, or null without data. `realTo` is exclusive
 * and runs past the data into the right margin, so both ends are clamped. With `centre`, a bar
 * counts only if its centre is within `[0, width]`.
 */
export function onScreenBars(
  vr: VisibleRangeLike,
  length: number,
  centre?: { x: (index: number) => number; width: number },
): { first: number; last: number } | null {
  if (length <= 0) return null;
  let first = Math.max(0, Math.min(length - 1, Math.floor(vr.realFrom)));
  let last = Math.max(first, Math.min(length - 1, Math.ceil(vr.realTo) - 1));
  // Edge bars cut in half count only when their centre is on screen. Otherwise refitting "the
  // bars in view" makes room for the cut bar each time, and the view slowly zooms out.
  if (centre) {
    while (first < last && centre.x(first) < 0) first++;
    while (last > first && centre.x(last) > centre.width) last--;
  }
  return { first, last };
}

/** The fields of a KLineChart `AxisRange`. */
export interface AxisRangeLike {
  from: number;
  to: number;
  range: number;
  realFrom: number;
  realTo: number;
  realRange: number;
  displayFrom: number;
  displayTo: number;
  displayRange: number;
}

/** Relabel a price range: values stay in price units, labels become `toReal(price)`. */
export function relabelRange<R extends AxisRangeLike>(r: R, toReal: (price: number) => number): R {
  const realFrom = toReal(r.from);
  const realTo = toReal(r.to);
  const realRange = realTo - realFrom;
  return { ...r, realFrom, realTo, realRange, displayFrom: realFrom, displayTo: realTo, displayRange: realRange };
}
