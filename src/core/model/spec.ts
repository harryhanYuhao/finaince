// Chart specification, format v2 (design/09 §9): a workspace holds windows, a window holds panes,
// a pane holds series. Serialisable; undo, save and export work on these objects.

import type { Interval } from './types';
import type { Alignment } from '../transforms/resample';
import type { PriceSource } from '../transforms/priceSource';
import type { SmoothingSpec } from '../transforms/smoothing';
import type { Span, StartDate } from '../time/customRange';

export type ChartType = 'candle' | 'line';
export type CandleStyle = 'candle_solid' | 'candle_stroke' | 'ohlc';
export type LineStyle = 'line' | 'area' | 'baseline' | 'step';
export type ScaleMode = 'linear' | 'log' | 'percent' | 'indexed100';
export type VolumeMode = 'off' | 'linear' | 'log';
export type DisplayZone = 'exchange' | 'local' | 'utc';
export type RangePreset = '1M' | '3M' | '6M' | 'YTD' | '1Y' | '5Y' | '10Y' | 'MAX';

/** A preset, or a custom span shown from a start date (design/04 §1.1). */
export type TimeFrame = { preset: RangePreset } | { start: StartDate; span: Span };

/** Window interval: the data's own, a fixed one, or chosen from the width (design/09 §9). */
export type WindowInterval = Interval | 'base' | 'auto';

export interface CandleSettings {
  style: CandleStyle;
  showIncomplete: boolean;
}

export interface LineSettings {
  priceSource: PriceSource;
  smoothing: SmoothingSpec;
  smoothInLogSpace: boolean;
  showRawGhost: boolean;
  style: LineStyle;
  width: 1 | 2 | 3 | 4;
}

/** Where a chart's data comes from (design/08 §1.1). Saved with the chart; bars are not. */
export type DataRef =
  | { kind: 'local'; datasetId: string; label: string }
  | { kind: 'sample'; sample: 'us500' }
  | { kind: 'massive'; ticker: string; multiplier: number; timespan: 'minute' | 'hour' | 'day' | 'week'; years: number }
  | { kind: 'custom'; endpoint: string; symbol: string };

/** Theme token name (`'up'`, `'accent.2'`…) or a literal colour (design/05 §2). */
export type ColorToken = string;

export interface PriceSeries {
  kind: 'price';
  id: string;
  data: DataRef | null;
  /** Runtime binding to the loaded dataset; re-resolved from `data` when a workspace opens. */
  datasetId: string | null;
  display: ChartType;
  candle: CandleSettings;
  line: LineSettings;
  color: ColorToken;
}

export interface VolumeSeries {
  kind: 'volume';
  id: string;
  /** The price series whose bars it shows. */
  follows: string;
  log: boolean;
}

export type SeriesSpec = PriceSeries | VolumeSeries;

export interface PaneScale {
  mode: 'auto' | 'price' | 'percent' | 'indexed100';
  log: boolean;
}

export interface PaneSpec {
  id: string;
  /** Share of the window's height. */
  height: number;
  collapsed: boolean;
  scale: PaneScale;
  series: SeriesSpec[];
}

export type AnnotationTool = 'segment' | 'ray' | 'hline' | 'vline' | 'channel' | 'fib' | 'text' | 'note';

export interface AnnotationSpec {
  id: string;
  tool: AnnotationTool;
  paneId: string;
  seriesId: string | null;
  points: { time: number; value: number }[];
  style: { color: ColorToken; width: 1 | 2 | 3 | 4; dash: 'solid' | 'dash' | 'dot' };
  text?: string;
  locked: boolean;
}

export interface WindowSpec {
  id: string;
  timeFrame: TimeFrame;
  interval: WindowInterval;
  alignment: Alignment;
  displayZone: DisplayZone;
  showGaps: boolean;
  grid: boolean;
  panes: PaneSpec[];
  annotations: AnnotationSpec[];
}

export type LayoutNode =
  | { kind: 'window'; windowId: string }
  | { kind: 'split'; dir: 'row' | 'column'; sizes: number[]; children: LayoutNode[] };

export interface LinkGroup {
  id: string;
  color: ColorToken;
  crosshair: boolean;
  timeRange: boolean;
  windowIds: string[];
}

export const DEFAULT_CANDLE: CandleSettings = { style: 'candle_solid', showIncomplete: true };

export const DEFAULT_LINE: LineSettings = {
  priceSource: 'close',
  smoothing: { method: 'none' },
  smoothInLogSpace: false,
  showRawGhost: true,
  style: 'area',
  width: 2,
};

export const DEFAULT_PANE_SCALE: PaneScale = { mode: 'auto', log: false };
export const PRICE_PANE_HEIGHT = 0.8;
export const VOLUME_PANE_HEIGHT = 0.2;

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function newPriceSeries(patch: Partial<Omit<PriceSeries, 'kind'>> = {}): PriceSeries {
  return {
    kind: 'price',
    id: newId('s'),
    data: null,
    datasetId: null,
    display: 'candle',
    candle: DEFAULT_CANDLE,
    line: DEFAULT_LINE,
    color: 'accent.1',
    ...patch,
  };
}

/** A window with one price series and, unless `volume` is off, a volume pane under it. */
export function newWindow(opts: { id?: string; price?: PriceSeries; volume?: VolumeMode; patch?: Partial<Omit<WindowSpec, 'id' | 'panes'>> } = {}): WindowSpec {
  const price = opts.price ?? newPriceSeries();
  const volume = opts.volume ?? 'linear';
  const panes: PaneSpec[] = [{ id: newId('p'), height: PRICE_PANE_HEIGHT, collapsed: false, scale: DEFAULT_PANE_SCALE, series: [price] }];
  if (volume !== 'off') {
    panes.push({
      id: newId('p'),
      height: VOLUME_PANE_HEIGHT,
      collapsed: false,
      scale: { mode: 'price', log: false },
      series: [{ kind: 'volume', id: newId('s'), follows: price.id, log: volume === 'log' }],
    });
  }
  return {
    id: opts.id ?? newId('win'),
    timeFrame: { preset: '1Y' },
    interval: 'base',
    alignment: 'calendar',
    displayZone: 'exchange',
    showGaps: false,
    grid: true,
    annotations: [],
    ...opts.patch,
    panes,
  };
}

/** The window's anchor (design/09 §5.2): the first price series of the first pane that has one. */
export function anchorOf(w: WindowSpec): PriceSeries | null {
  for (const p of w.panes) for (const s of p.series) if (s.kind === 'price') return s;
  return null;
}

export function priceSeriesOf(w: WindowSpec): PriceSeries[] {
  return w.panes.flatMap((p) => p.series.filter((s): s is PriceSeries => s.kind === 'price'));
}

/** The pane holding a series. */
export function paneOf(w: WindowSpec, seriesId: string): PaneSpec | null {
  return w.panes.find((p) => p.series.some((s) => s.id === seriesId)) ?? null;
}

export function volumeOf(w: WindowSpec, priceId: string): VolumeSeries | null {
  for (const p of w.panes) for (const s of p.series) if (s.kind === 'volume' && s.follows === priceId) return s;
  return null;
}

/**
 * Flat, read-only view of a window drawn as one main series with optional volume. The rendering
 * engine, the pipeline and the read-outs use it until they learn panes and several series
 * (design/09 §11, steps 9.3 and 9.5). Derived from the window, never stored or edited.
 */
export interface ChartView {
  windowId: string;
  seriesId: string;
  datasetId: string | null;
  data: DataRef | null;
  chartType: ChartType;
  interval: WindowInterval;
  alignment: Alignment;
  candle: CandleSettings;
  line: LineSettings;
  volume: VolumeMode;
  scale: ScaleMode;
  timeFrame: TimeFrame;
  showGaps: boolean;
  displayZone: DisplayZone;
  grid: boolean;
  /** Other price series (design/09 §5): in the first pane they are re-based with the anchor. */
  compares: CompareView[];
}

export interface CompareView {
  id: string;
  data: DataRef | null;
  datasetId: string | null;
  color: ColorToken;
  line: LineSettings;
  /** Index of its pane in the window; 0 = with the anchor. */
  paneIndex: number;
}

export function scaleModeOf(scale: PaneScale): ScaleMode {
  if (scale.mode === 'percent' || scale.mode === 'indexed100') return scale.mode;
  return scale.log ? 'log' : 'linear';
}

export function paneScaleFor(mode: ScaleMode): PaneScale {
  if (mode === 'percent' || mode === 'indexed100') return { mode, log: false };
  return { mode: 'auto', log: mode === 'log' };
}

export function chartView(w: WindowSpec): ChartView {
  const anchor = anchorOf(w) ?? newPriceSeries({ id: '' });
  const vol = volumeOf(w, anchor.id);
  const pane = paneOf(w, anchor.id);
  const compares: CompareView[] = compareSeriesOf(w).map((s) => ({
    id: s.id,
    data: s.data,
    datasetId: s.datasetId,
    color: s.color,
    line: s.line,
    paneIndex: w.panes.findIndex((p) => p.series.includes(s)),
  }));
  // `auto` (design/09 §7.1): two or more price series in the pane share a percent axis. Log is not
  // combined with re-based series yet.
  const comparing = compares.some((c) => c.paneIndex === 0);
  const scale: ScaleMode = !pane ? 'linear' : comparing ? (pane.scale.mode === 'indexed100' ? 'indexed100' : 'percent') : scaleModeOf(pane.scale);
  return {
    windowId: w.id,
    seriesId: anchor.id,
    datasetId: anchor.datasetId,
    data: anchor.data,
    chartType: anchor.display,
    interval: w.interval,
    alignment: w.alignment,
    candle: anchor.candle,
    line: anchor.line,
    volume: vol ? (vol.log ? 'log' : 'linear') : 'off',
    scale,
    timeFrame: w.timeFrame,
    showGaps: w.showGaps,
    displayZone: w.displayZone,
    grid: w.grid,
    compares,
  };
}

/** Only the fields that change the data (design/05 §3). */
export interface DerivationSpec {
  datasetId: string;
  kind: ChartType;
  interval: Interval;
  alignment: Alignment;
  priceSource: PriceSource;
  smoothing: SmoothingSpec;
  smoothInLogSpace: boolean;
}

export function derivationKey(d: DerivationSpec): string {
  return JSON.stringify([
    d.datasetId,
    d.kind,
    d.interval.unit,
    d.interval.count,
    d.alignment,
    d.kind === 'line' ? d.priceSource : '',
    d.kind === 'line' ? d.smoothing : '',
    d.kind === 'line' ? d.smoothInLogSpace : '',
  ]);
}

// ------------------------------------------------------------------------------- edit helpers
// These work on plain objects and on immer drafts.

/** Show, hide or re-scale the volume pane of a price series. */
export function setVolume(w: WindowSpec, priceId: string, mode: VolumeMode): void {
  const vol = volumeOf(w, priceId);
  if (mode === 'off') {
    if (!vol) return;
    for (const p of w.panes) p.series = p.series.filter((s) => s.id !== vol.id);
    dropEmptyPanes(w);
    return;
  }
  if (vol) {
    vol.log = mode === 'log';
    return;
  }
  w.panes.push({
    id: newId('p'),
    height: VOLUME_PANE_HEIGHT,
    collapsed: false,
    scale: { mode: 'price', log: false },
    series: [{ kind: 'volume', id: newId('s'), follows: priceId, log: mode === 'log' }],
  });
}

/** Set the y-axis of the pane holding a series. */
export function setScale(w: WindowSpec, seriesId: string, mode: ScaleMode): void {
  const pane = paneOf(w, seriesId);
  if (pane) pane.scale = paneScaleFor(mode);
}

/**
 * Move a series to another pane, or to a new pane at the bottom (design/09 §4). Panes left empty
 * are removed. Refused (returns false) when the first pane would lose its last price series (it
 * anchors the time axis) or when volume and price series would share a pane (volume has its own
 * units).
 */
export function moveSeries(w: WindowSpec, seriesId: string, target: string | 'new'): boolean {
  const from = paneOf(w, seriesId);
  if (!from || from.id === target) return false;
  const series = from.series.find((s) => s.id === seriesId)!;
  const to = target === 'new' ? null : w.panes.find((p) => p.id === target);
  if (target !== 'new' && !to) return false;
  if (to && to.series.some((s) => (s.kind === 'price') !== (series.kind === 'price'))) return false;
  if (from === w.panes[0] && series.kind === 'price' && !from.series.some((s) => s.kind === 'price' && s.id !== seriesId)) return false;
  from.series = from.series.filter((s) => s.id !== seriesId);
  const dest = to ?? { id: newId('p'), height: VOLUME_PANE_HEIGHT, collapsed: false, scale: series.kind === 'price' ? DEFAULT_PANE_SCALE : { mode: 'price', log: false }, series: [] };
  dest.series.push(series);
  if (!to) w.panes.push(dest);
  // Drawings anchored to the series go with it (design/09 §8.2).
  for (const a of w.annotations) if (a.seriesId === seriesId) a.paneId = dest.id;
  dropEmptyPanes(w);
  return true;
}

/** Set pane heights from measured sizes (any unit); stored as shares of the window, summing to 1. */
export function setPaneHeights(w: WindowSpec, sizes: Record<string, number>): void {
  const known = w.panes.filter((p) => (sizes[p.id] ?? 0) > 0);
  if (known.length !== w.panes.length) return;
  const total = known.reduce((a, p) => a + sizes[p.id], 0);
  for (const p of w.panes) p.height = Math.round((sizes[p.id] / total) * 1000) / 1000;
}

/** Pane heights as shares summing to 1. */
export function paneShares(w: WindowSpec): number[] {
  const total = w.panes.reduce((a, p) => a + p.height, 0) || 1;
  return w.panes.map((p) => p.height / total);
}

/** Colour tokens for added series, in order (design/09 §5.1). */
export const SERIES_COLORS = ['accent.2', 'accent.3', 'accent.4', 'accent.5', 'accent.6'] as const;

/** Compare series may be added up to this many per window (design/09 §5). */
export const MAX_COMPARE = SERIES_COLORS.length;

/** Price series other than the anchor. */
export function compareSeriesOf(w: WindowSpec): PriceSeries[] {
  const anchor = anchorOf(w);
  return priceSeriesOf(w).filter((s) => s !== anchor);
}

/**
 * Add a series to compare (design/09 §5): a line in the first pane, in the next unused colour.
 * Returns null when the window already has the maximum.
 */
export function addCompareSeries(w: WindowSpec, data: DataRef | null, datasetId: string | null): PriceSeries | null {
  const others = compareSeriesOf(w);
  if (others.length >= MAX_COMPARE) return null;
  const used = new Set(others.map((s) => s.color));
  const color = SERIES_COLORS.find((c) => !used.has(c)) ?? SERIES_COLORS[0];
  const series = newPriceSeries({ data, datasetId, display: 'line', color, line: { ...DEFAULT_LINE, style: 'line' } });
  w.panes[0].series.push(series);
  return series;
}

/** Remove a series and the volume that follows it; emptied panes go. The anchor can't be removed. */
export function removeSeries(w: WindowSpec, seriesId: string): boolean {
  const anchor = anchorOf(w);
  if (!anchor || anchor.id === seriesId || !paneOf(w, seriesId)) return false;
  for (const p of w.panes) p.series = p.series.filter((s) => s.id !== seriesId && !(s.kind === 'volume' && s.follows === seriesId));
  w.annotations = w.annotations.filter((a) => a.seriesId !== seriesId);
  dropEmptyPanes(w);
  return true;
}

/** Remove panes left without series, and the drawings that were in them. */
function dropEmptyPanes(w: WindowSpec): void {
  w.panes = w.panes.filter((p) => p.series.length > 0);
  const ids = new Set(w.panes.map((p) => p.id));
  w.annotations = w.annotations.filter((a) => ids.has(a.paneId));
}

// ------------------------------------------------------------------------------- drawings

export type AnnotationStyle = AnnotationSpec['style'];

export const DEFAULT_ANNOTATION_STYLE: AnnotationStyle = { color: 'accent.1', width: 1, dash: 'solid' };

/** Tools that take text (design/09 §8.1). */
export function isTextTool(tool: AnnotationTool): boolean {
  return tool === 'text' || tool === 'note';
}

/** The series a new drawing in a pane is anchored to: its first price series, if any (§8.2). */
export function seriesForPane(w: WindowSpec, paneId: string): string | null {
  return w.panes.find((p) => p.id === paneId)?.series.find((s) => s.kind === 'price')?.id ?? null;
}

export function addAnnotation(w: WindowSpec, a: Omit<AnnotationSpec, 'id' | 'seriesId'> & { id?: string }): AnnotationSpec | null {
  if (!w.panes.some((p) => p.id === a.paneId)) return null;
  const full: AnnotationSpec = { ...a, id: a.id ?? newId('a'), seriesId: a.tool === 'vline' ? null : seriesForPane(w, a.paneId) };
  w.annotations.push(full);
  return full;
}

export function updateAnnotation(w: WindowSpec, id: string, patch: Partial<Pick<AnnotationSpec, 'points' | 'style' | 'text' | 'locked'>>): boolean {
  const a = w.annotations.find((x) => x.id === id);
  if (!a) return false;
  Object.assign(a, patch);
  return true;
}

export function removeAnnotation(w: WindowSpec, id: string): boolean {
  const n = w.annotations.length;
  w.annotations = w.annotations.filter((a) => a.id !== id);
  return w.annotations.length < n;
}
