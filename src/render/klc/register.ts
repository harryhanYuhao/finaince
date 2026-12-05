// One-time registration of FinAInce's custom KLineChart pieces (design/05 §5.1).

import { registerIndicator, registerOverlay, registerYAxis, type Chart, type KLineData } from 'klinecharts';
import { onScreenBars, relabelRange } from './onScreen';

export const FX_LINE = 'FX_LINE';
export const FX_GAP = 'fxGap';
export const FX_MEASURE = 'fxMeasure';
export const INDEXED_100 = 'indexed100';
export const FX_PERCENT = 'fxPercent';
export const FX_COMPARE = 'FX_COMPARE';
export const FX_SERIES = 'FX_SERIES';
export const FX_TEXT = 'fxText';

/** A text label or note (a label on a coloured box) at one point (design/09 §8.1). */
export interface FxTextExtend {
  text: string;
  note: boolean;
  color: string;
  /** Text colour on a note's box. */
  onColor: string;
  scale: number;
}

/** Compare series drawn in the price pane (design/09 §5–7): columns of `KLineData.cmp`. */
export interface FxCompareExtend {
  series: { id: string; col: number; color: string }[];
  width: number;
  /** Ids of series that can't be re-based (values ≤ 0 in view); reported, not drawn. */
  onIssues: (ids: string[]) => void;
}

/** One series in its own pane, in its own units. */
export interface FxSeriesExtend {
  col: number;
}

export interface FxLineExtend {
  /** Draw the raw sampled line ourselves (step/baseline styles). */
  rawStyle: 'none' | 'step' | 'baseline';
  rawColor: string;
  upColor: string;
  downColor: string;
  upFill: string;
  downFill: string;
  showSmooth: boolean;
  smoothColor: string;
  width: number;
}

interface FxLineData {
  smooth: number | null;
  raw: number | null;
}

let registered = false;

export function registerKlcExtensions(): void {
  if (registered) return;
  registered = true;

  // Smoothed line + step/baseline renderer, reading values precomputed by the worker.
  registerIndicator<FxLineData, number, FxLineExtend>({
    name: FX_LINE,
    shortName: 'Line',
    series: 'price',
    precision: 2,
    figures: [{ key: 'smooth', type: 'line' }],
    calc: (dataList: KLineData[]) =>
      dataList.map((d) => ({
        smooth: typeof d.smooth === 'number' && Number.isFinite(d.smooth) ? d.smooth : null,
        raw: typeof d.line === 'number' && Number.isFinite(d.line) ? d.line : null,
      })),
    draw: ({ ctx, chart, indicator, xAxis, yAxis, bounding }) => {
      const ext = indicator.extendData;
      if (!ext) return true;
      const { realFrom, realTo } = chart.getVisibleRange();
      const from = Math.max(0, realFrom - 1);
      const to = Math.min(indicator.result.length, realTo + 1);
      const res = indicator.result;
      const half = chart.getBarSpace().halfBar;
      ctx.setLineDash([]);

      if (ext.rawStyle !== 'none') {
        // Baseline value = first visible raw value.
        let base: number | null = null;
        for (let i = Math.max(0, realFrom); i < to && base === null; i++) base = res[i]?.raw ?? null;
        const baseY = base === null ? 0 : yAxis.convertToPixel(base);
        ctx.lineWidth = ext.width;
        ctx.lineJoin = 'round';
        const pts: Array<[number, number]> = [];
        for (let i = from; i < to; i++) {
          const v = res[i]?.raw;
          if (v === null || v === undefined) continue;
          const x = xAxis.convertToPixel(i);
          const y = yAxis.convertToPixel(v);
          if (ext.rawStyle === 'step' && pts.length) pts.push([x - half, pts[pts.length - 1][1]], [x - half, y]);
          pts.push([x, y]);
        }
        if (pts.length > 1) {
          if (ext.rawStyle === 'baseline' && base !== null) {
            // Fill above (up) and below (down) the baseline with clipping.
            for (const [clipTop, fill, stroke] of [
              [true, ext.upFill, ext.upColor],
              [false, ext.downFill, ext.downColor],
            ] as const) {
              ctx.save();
              ctx.beginPath();
              if (clipTop) ctx.rect(0, 0, bounding.width, baseY);
              else ctx.rect(0, baseY, bounding.width, bounding.height - baseY);
              ctx.clip();
              ctx.beginPath();
              ctx.moveTo(pts[0][0], baseY);
              for (const [x, y] of pts) ctx.lineTo(x, y);
              ctx.lineTo(pts[pts.length - 1][0], baseY);
              ctx.closePath();
              ctx.fillStyle = fill;
              ctx.fill();
              ctx.beginPath();
              ctx.moveTo(pts[0][0], pts[0][1]);
              for (const [x, y] of pts) ctx.lineTo(x, y);
              ctx.strokeStyle = stroke;
              ctx.stroke();
              ctx.restore();
            }
            ctx.save();
            ctx.setLineDash([3, 4]);
            ctx.lineWidth = 1;
            ctx.strokeStyle = ext.rawColor;
            ctx.beginPath();
            ctx.moveTo(0, baseY);
            ctx.lineTo(bounding.width, baseY);
            ctx.stroke();
            ctx.restore();
          } else {
            ctx.strokeStyle = ext.rawColor;
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (const [x, y] of pts) ctx.lineTo(x, y);
            ctx.stroke();
          }
        }
      }

      if (ext.showSmooth) {
        ctx.lineWidth = ext.width;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = ext.smoothColor;
        ctx.beginPath();
        let started = false;
        for (let i = from; i < to; i++) {
          const v = res[i]?.smooth;
          if (v === null || v === undefined) {
            started = false;
            continue;
          }
          const x = xAxis.convertToPixel(i);
          const y = yAxis.convertToPixel(v);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      return true; // we drew everything; skip default figures
    },
  });

  // Dotted vertical marker before a bar that follows missing data.
  registerOverlay<{ color: string }>({
    name: FX_GAP,
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, bounding, chart, overlay }) => {
      const x = coordinates[0].x - chart.getBarSpace().halfBar;
      return [
        {
          type: 'line',
          attrs: { coordinates: [{ x, y: 0 }, { x, y: bounding.height }] },
          styles: { style: 'dashed', dashedValue: [2, 3], color: overlay.extendData?.color ?? '#B8892B', size: 1 },
          ignoreEvent: true,
        },
      ];
    },
  });

  // Measure tool: Δprice, Δ%, Δbars between two clicks.
  registerOverlay<{ fill: string; text: string; up: string; down: string; precision: number; scale: number }>({
    name: FX_MEASURE,
    totalStep: 3,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: true,
    needDefaultYAxisFigure: true,
    createPointFigures: ({ coordinates, overlay }) => {
      if (coordinates.length < 2) return [];
      const [a, b] = coordinates;
      const [pa, pb] = overlay.points;
      const ext = overlay.extendData;
      const k = ext.scale ?? 1;
      const dv = (pb.value ?? 0) - (pa.value ?? 0);
      const pct = pa.value ? (dv / pa.value) * 100 : 0;
      const bars = (pb.dataIndex ?? 0) - (pa.dataIndex ?? 0);
      const color = dv >= 0 ? ext.up : ext.down;
      const sign = dv >= 0 ? '+' : '−';
      const text = `${sign}${Math.abs(dv).toFixed(ext.precision)} (${sign}${Math.abs(pct).toFixed(2)}%) · ${Math.abs(bars)} bars`;
      return [
        {
          type: 'rect',
          attrs: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) },
          styles: { style: 'fill', color: ext.fill },
        },
        {
          type: 'text',
          ignoreEvent: true,
          attrs: { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) - 6 * k, text, align: 'center', baseline: 'bottom' },
          styles: { color: '#fff', backgroundColor: color, borderRadius: 4 * k, paddingLeft: 6 * k, paddingRight: 6 * k, paddingTop: 3 * k, paddingBottom: 3 * k, size: Math.round(12 * k) },
        },
      ];
    },
  });

  // Compare lines in the price pane, re-based at the first bar on screen (design/09 §7, spike 9.4).
  // No figures: the y-axis includes these values in its range itself.
  registerIndicator<null, number, FxCompareExtend>({
    name: FX_COMPARE,
    shortName: 'Compare',
    series: 'price',
    figures: [],
    calc: (list) => list.map(() => null),
    draw: ({ ctx, chart, indicator, xAxis, yAxis }) => {
      const ext = indicator.extendData;
      if (!ext) return true;
      const list = chart.getDataList();
      const r = rebase(chart, ext.series.map((s) => s.col));
      if (!r) return true;
      const { realFrom, realTo } = chart.getVisibleRange();
      const from = Math.max(0, realFrom - 1);
      const to = Math.min(list.length, realTo + 1);
      ctx.setLineDash([]);
      ctx.lineWidth = ext.width;
      ctx.lineJoin = 'round';
      const issues: string[] = [];
      ext.series.forEach((s, k) => {
        if (r.blocked[k]) {
          issues.push(s.id);
          return;
        }
        const base = r.bases[k];
        if (base === null) return;
        ctx.strokeStyle = s.color;
        ctx.beginPath();
        let started = false;
        for (let i = from; i < to; i++) {
          const v = cmpAt(list[i], s.col);
          // Connect across missing values: nothing is filled in, the line just skips them.
          if (v === null) continue;
          const x = xAxis.convertToPixel(i);
          const y = yAxis.convertToPixel((r.anchorBase * v) / base);
          if (started) ctx.lineTo(x, y);
          else {
            ctx.moveTo(x, y);
            started = true;
          }
        }
        ctx.stroke();
      });
      ext.onIssues(issues);
      return true;
    },
  });

  // A series in its own pane: KLineChart draws the line and scales the pane to it.
  registerIndicator<{ v: number | null }, number, FxSeriesExtend>({
    name: FX_SERIES,
    shortName: 'Series',
    series: 'normal',
    precision: 2,
    figures: [{ key: 'v', type: 'line' }],
    calc: (list, indicator) => list.map((d) => ({ v: cmpAt(d, indicator.extendData?.col ?? 0) })),
  });

  // Re-based scales (design/04 §2.1). Values stay in price units so KLineChart still draws the bars;
  // only the labels change. KLineChart's own `percentage` axis takes its base at
  // `getVisibleRange().from`, a bar off screen, so we use our own (spike-notes 9.4).
  const linear = {
    minSpan: () => 0.01,
    valueToRealValue: (value: number, { range }: { range: { from: number; range: number; realFrom: number; realRange: number } }) =>
      range.range === 0 ? range.realFrom : ((value - range.from) / range.range) * range.realRange + range.realFrom,
    realValueToValue: (value: number, { range }: { range: { from: number; range: number; realFrom: number; realRange: number } }) =>
      range.realRange === 0 ? range.from : ((value - range.realFrom) / range.realRange) * range.range + range.from,
  };

  // Percent change from the first bar on screen.
  registerYAxis({
    name: FX_PERCENT,
    ...linear,
    displayValueToText: (value) => `${value.toFixed(2)}%`,
    createRange: ({ chart, paneId, defaultRange }) => {
      const base = screenBase(chart);
      return base === null ? defaultRange : relabelRange(withCompare(chart, paneId, defaultRange), (p) => (p / base - 1) * 100);
    },
  });

  // Text and notes (design/09 §8.1): one click places it; the text comes from a dialog.
  registerOverlay<FxTextExtend>({
    name: FX_TEXT,
    totalStep: 2,
    needDefaultPointFigure: true,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures: ({ coordinates, overlay }) => {
      const e = overlay.extendData;
      const c = coordinates[0];
      if (!c || !e) return [];
      const k = e.scale ?? 1;
      return [
        {
          type: 'text',
          attrs: { x: c.x, y: c.y - 4 * k, text: e.text || '…', align: 'left', baseline: 'bottom' },
          styles: {
            color: e.note ? e.onColor : e.color,
            backgroundColor: e.note ? e.color : 'transparent',
            size: Math.round(12 * k),
            borderRadius: 4 * k,
            paddingLeft: e.note ? 6 * k : 0,
            paddingRight: e.note ? 6 * k : 0,
            paddingTop: e.note ? 3 * k : 0,
            paddingBottom: e.note ? 3 * k : 0,
          },
        },
      ];
    },
  });

  // Price indexed to 100 at the first bar on screen.
  registerYAxis({
    name: INDEXED_100,
    ...linear,
    displayValueToText: (value) => value.toFixed(2),
    createRange: ({ chart, paneId, defaultRange }) => {
      const base = screenBase(chart);
      return base === null ? defaultRange : relabelRange(withCompare(chart, paneId, defaultRange), (p) => (p / base) * 100);
    },
  });
}

/** Base of the re-based scales: the first bar on screen, by its line value (the close for candles). */
function screenBase(chart: Chart): number | null {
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

/** Widen a price-pane range so it covers the compare lines drawn in it, in anchor-price units. */
function withCompare<R extends { from: number; to: number; range: number }>(chart: Chart, paneId: string, range: R): R {
  const ind = chart.getIndicators({ paneId, name: FX_COMPARE })[0] as { extendData?: FxCompareExtend; visible?: boolean } | undefined;
  const series = ind?.visible === false ? [] : (ind?.extendData?.series ?? []);
  if (!series.length) return range;
  const r = rebase(chart, series.map((s) => s.col));
  const list = chart.getDataList();
  const bars = visibleBars(chart);
  if (!r || !bars) return range;
  let lo = range.from;
  let hi = range.to;
  for (let i = bars.first; i <= bars.last; i++) {
    series.forEach((s, k) => {
      const base = r.bases[k];
      const v = cmpAt(list[i], s.col);
      if (r.blocked[k] || base === null || v === null) return;
      const y = (r.anchorBase * v) / base;
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    });
  }
  return { ...range, from: lo, to: hi, range: hi - lo };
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
