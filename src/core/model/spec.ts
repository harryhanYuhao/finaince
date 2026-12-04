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
    scale: pane ? scaleModeOf(pane.scale) : 'linear',
    timeFrame: w.timeFrame,
    showGaps: w.showGaps,
    displayZone: w.displayZone,
    grid: w.grid,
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
    w.panes = w.panes.filter((p) => p.series.length > 0);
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
