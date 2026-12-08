// Settings read from storage or imported files (design/08 §1.3). Every value comes back valid and
// within the ranges the settings panel offers, so a damaged or hand-edited file can't crash the
// legend or make the data worker build an enormous smoothing kernel.

import type { SmoothingSpec } from '../transforms/smoothing';
import type { PriceSource } from '../transforms/priceSource';
import type { Span, StartDate } from '../time/customRange';
import type { Interval } from './types';
import type { Alignment } from '../transforms/resample';
import type { CandleSettings, LineSettings, RangePreset, TimeFrame, WindowInterval } from './spec';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const oneOf = <T extends string>(v: unknown, vals: readonly T[], fallback: T): T => (vals.includes(v as T) ? (v as T) : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

/** A whole number within [lo, hi]; out-of-range values are clamped, anything else is the fallback. */
function int(v: unknown, lo: number, hi: number, fallback: number): number {
  return num(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback;
}

function real(v: unknown, lo: number, hi: number, fallback: number): number {
  return num(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

/** Smoothing parameter ranges, as offered by the settings panel. */
export const SMOOTHING_LIMITS = {
  window: [2, 200],
  span: [2, 200],
  sigma: [0.5, 50],
  savgolWindow: [5, 201],
} as const;

const EDGES = ['trim', 'shrink'] as const;

export function parseSmoothing(v: unknown): SmoothingSpec {
  if (!isObj(v)) return { method: 'none' };
  const [w0, w1] = SMOOTHING_LIMITS.window;
  switch (v.method) {
    case 'sma':
    case 'wma':
      return { method: v.method, window: int(v.window, w0, w1, 20) };
    case 'ema':
      return { method: 'ema', span: int(v.span, SMOOTHING_LIMITS.span[0], SMOOTHING_LIMITS.span[1], 20) };
    case 'gaussian':
      return { method: 'gaussian', sigma: real(v.sigma, SMOOTHING_LIMITS.sigma[0], SMOOTHING_LIMITS.sigma[1], 4), edge: oneOf(v.edge, EDGES, 'trim') };
    case 'savgol': {
      const [s0, s1] = SMOOTHING_LIMITS.savgolWindow;
      const window = int(v.window, s0, s1, 21);
      return {
        method: 'savgol',
        // The window is odd.
        window: window % 2 ? window : window + 1 > s1 ? window - 1 : window + 1,
        order: ([2, 3, 4] as const).find((o) => o === v.order) ?? 2,
        edge: oneOf(v.edge, EDGES, 'trim'),
      };
    }
    default:
      return { method: 'none' };
  }
}

const PRICE_SOURCES: readonly PriceSource[] = ['close', 'hlc3', 'hl2', 'ohlc4', 'meanClose'];

export function parseLineSettings(v: unknown, d: LineSettings): LineSettings {
  const p = isObj(v) ? v : {};
  return {
    priceSource: oneOf(p.priceSource, PRICE_SOURCES, d.priceSource),
    smoothing: p.smoothing === undefined ? d.smoothing : parseSmoothing(p.smoothing),
    smoothInLogSpace: bool(p.smoothInLogSpace, d.smoothInLogSpace),
    showRawGhost: bool(p.showRawGhost, d.showRawGhost),
    style: oneOf(p.style, ['line', 'area', 'baseline', 'step'] as const, d.style),
    width: ([1, 2, 3, 4] as const).find((w) => w === p.width) ?? d.width,
  };
}

export function parseCandleSettings(v: unknown, d: CandleSettings): CandleSettings {
  const p = isObj(v) ? v : {};
  return {
    style: oneOf(p.style, ['candle_solid', 'candle_stroke', 'ohlc'] as const, d.style),
    showIncomplete: bool(p.showIncomplete, d.showIncomplete),
  };
}

export const PRESETS: readonly RangePreset[] = ['1M', '3M', '6M', 'YTD', '1Y', '5Y', '10Y', 'MAX'];
const SPAN_UNITS = ['day', 'week', 'month', 'year'] as const;

/** Years a custom range may start in, and the longest span. */
export const START_YEARS = [1800, 2200] as const;
export const MAX_SPAN_COUNT = 1000;

/** A preset, or a custom range with a valid start date and a positive span; else the default. */
export function parseTimeFrame(v: unknown, fallback: TimeFrame): TimeFrame {
  if (isObj(v) && PRESETS.includes(v.preset as RangePreset)) return { preset: v.preset as RangePreset };
  if (!isObj(v) || !isObj(v.start) || !isObj(v.span)) return fallback;
  const { start: s, span: n } = v;
  const whole = (x: unknown) => (num(x) ? Math.floor(x) : NaN);
  const year = whole(s.year);
  const count = whole(n.count);
  if (!(year >= START_YEARS[0] && year <= START_YEARS[1]) || !(count >= 1) || !SPAN_UNITS.includes(n.unit as never)) return fallback;
  const start: StartDate = { year };
  const month = whole(s.month);
  if (month >= 1 && month <= 12) {
    start.month = month;
    // A day only with a month, and only one that exists in it.
    const day = whole(s.day);
    if (day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate()) start.day = day;
  }
  const span: Span = { count: Math.min(MAX_SPAN_COUNT, count), unit: n.unit as Span['unit'] };
  return { start, span };
}

const INTERVAL_UNITS = ['second', 'minute', 'hour', 'day', 'week', 'month', 'year'] as const;

/** `'base'`, `'auto'` (when allowed) or a fixed interval of up to 1000 units; else `'base'`. */
export function parseInterval(v: unknown, allowAuto = true): WindowInterval {
  if (v === 'base' || (allowAuto && v === 'auto')) return v;
  if (isObj(v) && INTERVAL_UNITS.includes(v.unit as never) && num(v.count) && v.count >= 1) {
    return { unit: v.unit as Interval['unit'], count: Math.min(1000, Math.floor(v.count)) };
  }
  return 'base';
}

export function parseAlignment(v: unknown): Alignment {
  return oneOf(v, ['calendar', 'rollingFirst', 'rollingLast'] as const, 'calendar');
}
