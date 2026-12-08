// Re-basing at the first bar on screen (design/09 §7.2, spike-notes 9.4): which bars are on screen,
// their base values, and compare columns. Only KLineChart's types are used, so this runs in tests.

import type { Chart, KLineData } from 'klinecharts';
import { onScreenBars } from './onScreen';

/** Base of the re-based scales: the first bar on screen, by its line value (the close for candles). */
export function screenBase(chart: Chart): number | null {
  const list = chart.getDataList();
  const bars = visibleBars(chart);
  if (!bars) return null;
  const k = list[bars.first];
  const v = (k.line as number | undefined) ?? k.close;
  return Number.isFinite(v) && v !== 0 ? v : null;
}

/** Value of compare column `col` on a bar, or null. */
export function cmpAt(d: KLineData | undefined, col: number): number | null {
  const v = (d?.cmp as ArrayLike<number> | undefined)?.[col];
  return v !== undefined && Number.isFinite(v) ? v : null;
}

/**
 * Bases for re-basing compare columns at the first bar on screen (design/09 §7.2): the anchor's
 * value there, and each column's first value on screen (a series starting later uses its first).
 * A column with a value ≤ 0 on screen is blocked: percent change from it is undefined.
 */
export function rebase(chart: Chart, cols: number[]): { anchorBase: number; bases: (number | null)[]; blocked: boolean[] } | null {
  const anchorBase = screenBase(chart);
  if (anchorBase === null) return null;
  const list = chart.getDataList();
  const bars = visibleBars(chart);
  const bases: (number | null)[] = cols.map(() => null);
  const blocked = cols.map(() => false);
  if (!bars) return { anchorBase, bases, blocked };
  for (let i = bars.first; i <= bars.last; i++) {
    cols.forEach((col, k) => {
      const v = cmpAt(list[i], col);
      if (v === null) return;
      if (v <= 0) blocked[k] = true;
      else if (bases[k] === null) bases[k] = v;
    });
  }
  return { anchorBase, bases, blocked };
}

/**
 * Bars on screen, edge bars only when their centre is visible (onScreen.ts): the base of re-based
 * scales, the range for stats, and the dates kept when data reloads.
 */
export function visibleBars(chart: Chart): { first: number; last: number } | null {
  const width = chart.getSize('candle_pane', 'main')?.width ?? 0;
  const x = (dataIndex: number) => (chart.convertToPixel({ dataIndex }, { paneId: 'candle_pane' }) as { x?: number }).x ?? 0;
  return onScreenBars(chart.getVisibleRange(), chart.getDataList().length, width > 0 ? { x, width } : undefined);
}
