// Format v1 (one ChartSpec per chart) and its upgrade to a v2 window (design/09 §9.1).
// Only `parseWorkspace` uses this file.

import type { Interval } from './types';
import type { Alignment } from '../transforms/resample';
import type { PriceSource } from '../transforms/priceSource';
import type { SmoothingSpec } from '../transforms/smoothing';
import {
  DEFAULT_CANDLE,
  DEFAULT_LINE,
  newPriceSeries,
  newWindow,
  setScale,
  type CandleStyle,
  type ChartType,
  type DataRef,
  type DisplayZone,
  type LineStyle,
  type RangePreset,
  type ScaleMode,
  type TimeFrame,
  type VolumeMode,
  type WindowSpec,
} from './spec';

export interface ChartSpecV1 {
  version: 1;
  datasetId: string | null;
  data: DataRef | null;
  chartType: ChartType;
  timeFrame: TimeFrame;
  candle: { interval: Interval | 'base'; alignment: Alignment; style: CandleStyle; showIncomplete: boolean };
  line: {
    step: Interval | 'base' | 'auto';
    priceSource: PriceSource;
    smoothing: SmoothingSpec;
    smoothInLogSpace: boolean;
    showRawGhost: boolean;
    style: LineStyle;
    width: 1 | 2 | 3 | 4;
  };
  volume: VolumeMode;
  scale: ScaleMode;
  showGaps: boolean;
  displayZone: DisplayZone;
  grid: boolean;
}

export const DEFAULT_SPEC_V1: ChartSpecV1 = {
  version: 1,
  datasetId: null,
  data: null,
  chartType: 'candle',
  timeFrame: { preset: '1Y' },
  candle: { interval: 'base', alignment: 'calendar', ...DEFAULT_CANDLE },
  line: { step: 'auto', ...DEFAULT_LINE },
  volume: 'linear',
  scale: 'linear',
  showGaps: false,
  displayZone: 'exchange',
  grid: true,
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 500): v is string => typeof v === 'string' && v.length <= max;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const PRESETS: RangePreset[] = ['1M', '3M', '6M', 'YTD', '1Y', '5Y', '10Y', 'MAX'];
const SPAN_UNITS = ['day', 'week', 'month', 'year'];
const TIMESPANS = ['minute', 'hour', 'day', 'week'];

export function parseDataRef(v: unknown): DataRef | null {
  if (!isObj(v)) return null;
  switch (v.kind) {
    case 'local':
      return str(v.datasetId, 100) && str(v.label) ? { kind: 'local', datasetId: v.datasetId, label: v.label } : null;
    case 'sample':
      return v.sample === 'us500' ? { kind: 'sample', sample: 'us500' } : null;
    case 'massive':
      return str(v.ticker, 30) && num(v.multiplier) && TIMESPANS.includes(v.timespan as string) && num(v.years)
        ? { kind: 'massive', ticker: v.ticker, multiplier: v.multiplier, timespan: v.timespan as 'day', years: v.years }
        : null;
    case 'custom':
      return str(v.endpoint) && str(v.symbol, 50) ? { kind: 'custom', endpoint: v.endpoint, symbol: v.symbol } : null;
    default:
      return null;
  }
}

export function parseTimeFrame(v: unknown): TimeFrame {
  if (isObj(v) && PRESETS.includes(v.preset as RangePreset)) return { preset: v.preset as RangePreset };
  if (isObj(v) && isObj(v.start) && isObj(v.span) && num(v.start.year) && num(v.span.count) && SPAN_UNITS.includes(v.span.unit as string)) {
    const start: { year: number; month?: number; day?: number } = { year: v.start.year };
    if (num(v.start.month)) start.month = v.start.month;
    if (num(v.start.day) && start.month) start.day = v.start.day;
    return { start, span: { count: v.span.count, unit: v.span.unit as 'day' } };
  }
  return DEFAULT_SPEC_V1.timeFrame;
}

/** Defaults for anything missing; nested groups are merged so new fields get defaults. */
export function normaliseSpecV1(raw: unknown): ChartSpecV1 {
  const p = isObj(raw) ? raw : {};
  const pick = <K extends keyof ChartSpecV1>(k: K, ok: (v: unknown) => boolean): ChartSpecV1[K] => (ok(p[k]) ? (p[k] as ChartSpecV1[K]) : DEFAULT_SPEC_V1[k]);
  const oneOf = (...vals: string[]) => (v: unknown) => vals.includes(v as string);
  return {
    version: 1,
    datasetId: str(p.datasetId, 100) ? p.datasetId : null,
    data: parseDataRef(p.data),
    chartType: pick('chartType', oneOf('candle', 'line')),
    timeFrame: parseTimeFrame(p.timeFrame),
    candle: { ...DEFAULT_SPEC_V1.candle, ...(isObj(p.candle) ? p.candle : {}) },
    line: { ...DEFAULT_SPEC_V1.line, ...(isObj(p.line) ? p.line : {}) },
    volume: pick('volume', oneOf('off', 'linear', 'log')),
    scale: pick('scale', oneOf('linear', 'log', 'percent', 'indexed100')),
    showGaps: pick('showGaps', (v) => typeof v === 'boolean'),
    displayZone: pick('displayZone', oneOf('exchange', 'local', 'utc')),
    grid: pick('grid', (v) => typeof v === 'boolean'),
  };
}

/** One v1 chart → one v2 window (table in design/09 §9.1). */
export function windowFromV1(spec: ChartSpecV1, id?: string): WindowSpec {
  const { interval, alignment, ...candle } = spec.candle;
  const { step, ...line } = spec.line;
  const price = newPriceSeries({ data: spec.data, datasetId: spec.datasetId, display: spec.chartType, candle, line });
  const w = newWindow({
    id,
    price,
    volume: spec.volume,
    patch: {
      timeFrame: spec.timeFrame,
      interval: spec.chartType === 'candle' ? interval : step,
      alignment,
      displayZone: spec.displayZone,
      showGaps: spec.showGaps,
      grid: spec.grid,
    },
  });
  setScale(w, price.id, spec.scale);
  return w;
}
