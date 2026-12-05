// Resolve user settings against a dataset: time-frame presets and the effective interval/step.

import type { DatasetMeta, Interval, TimeRange } from '@/core/model/types';
import type { ChartView, DerivationSpec, RangePreset, TimeFrame } from '@/core/model/spec';
import { sameInterval } from '@/core/time/interval';
import { checkTarget, intervalMs } from '@/core/time/interval';
import { autoStep } from '@/core/transforms/autoStep';
import { tradingDay } from '@/core/time/tradingDate';
import { DAY, civilToDays, daysToCivil } from '@/core/time/tz';
import { customRange } from '@/core/time/customRange';

export const RANGE_PRESETS: RangePreset[] = ['1M', '3M', '6M', 'YTD', '1Y', '5Y', '10Y', 'MAX'];

function minusMonths(t: number, months: number): number {
  const d = new Date(t);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.getTime();
}

/** Presets are resolved against the dataset's last bar, not "today" (design/04 §1.1). */
export function resolveTimeFrame(tf: TimeFrame, meta: DatasetMeta): TimeRange {
  const { from: first, to: last } = meta.range;
  if ('start' in tf) {
    // Clamp to the data; a window entirely outside it falls back to the nearest edge.
    const r = customRange(tf.start, tf.span, meta.session);
    const from = Math.min(Math.max(first, r.from), last);
    return { from, to: Math.max(from, Math.min(last, r.to)) };
  }
  let from: number;
  switch (tf.preset) {
    case '1M':
      from = minusMonths(last, 1);
      break;
    case '3M':
      from = minusMonths(last, 3);
      break;
    case '6M':
      from = minusMonths(last, 6);
      break;
    case 'YTD': {
      const { year } = daysToCivil(tradingDay(last, meta.session));
      from = civilToDays(year, 1, 1) * DAY - DAY; // include a bar opening the evening before 1 Jan
      break;
    }
    case '1Y':
      from = minusMonths(last, 12);
      break;
    case '5Y':
      from = minusMonths(last, 60);
      break;
    case '10Y':
      from = minusMonths(last, 120);
      break;
    case 'MAX':
      from = first;
      break;
  }
  return { from: Math.max(first, from), to: last };
}

/** Presets with fewer than ~5 bars of the target interval are disabled. */
export function presetEnabled(preset: RangePreset, meta: DatasetMeta, interval: Interval): boolean {
  const r = resolveTimeFrame({ preset }, meta);
  if (preset === 'MAX') return true;
  if (r.from <= meta.range.from && preset !== 'YTD') {
    // Range longer than the data: still allowed but identical to MAX for long presets.
    return true;
  }
  return (r.to - r.from) / intervalMs(interval) >= 4.5;
}

export function baseOr(i: Interval | 'base', meta: DatasetMeta): Interval {
  return i === 'base' ? meta.baseInterval : i;
}

/** Effective data interval for the chart, plus the derivation spec for the worker. */
export function resolveDerivation(spec: ChartView, meta: DatasetMeta, plotWidthPx: number): DerivationSpec {
  let interval: Interval;
  if (spec.interval === 'auto') {
    // The coarsest step at which the time frame still fits: thin lines can be denser than candles.
    const tf = resolveTimeFrame(spec.timeFrame, meta);
    const bars = Math.max(1, Math.round((tf.to - tf.from) / intervalMs(meta.baseInterval)) + 1);
    interval = autoStep(meta.baseInterval, bars, plotWidthPx, spec.chartType === 'line' ? LINE_MIN_SLOT_PX : CANDLE_MIN_READABLE_PX);
  } else {
    interval = baseOr(spec.interval, meta);
  }
  if (!checkTarget(meta.baseInterval, interval).ok) interval = meta.baseInterval;
  return {
    datasetId: meta.id,
    kind: spec.chartType,
    interval,
    alignment: spec.alignment,
    priceSource: spec.line.priceSource,
    smoothing: spec.line.smoothing,
    smoothInLogSpace: spec.line.smoothInLogSpace,
  };
}

export interface WindowDerivation {
  anchor: DerivationSpec;
  /** One per `view.compares`; null when its data isn't loaded or can't be built at the interval. */
  compares: (DerivationSpec | null)[];
  /** The interval was raised above the anchor's own choice for a coarser compare series. */
  raisedFor: string[];
}

/**
 * Derivations of every series in a window at one interval (design/09 §6.2). The interval is the
 * anchor's choice, raised to the source interval of a compare series that can't be built finer.
 */
export function resolveWindow(view: ChartView, meta: DatasetMeta, compareMetas: (DatasetMeta | null)[], plotWidthPx: number): WindowDerivation {
  const own = resolveDerivation(view, meta, plotWidthPx);
  let interval = own.interval;
  const raisedFor: string[] = [];
  for (let pass = 0; pass < compareMetas.length; pass++) {
    let changed = false;
    for (const m of compareMetas) {
      if (!m || checkTarget(m.baseInterval, interval).ok) continue;
      if (checkTarget(meta.baseInterval, m.baseInterval).ok && intervalMs(m.baseInterval) > intervalMs(interval)) {
        interval = m.baseInterval;
        if (!raisedFor.includes(m.id)) raisedFor.push(m.id);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const anchor = sameInterval(interval, own.interval) ? own : { ...own, interval };
  const compares = view.compares.map((c, i): DerivationSpec | null => {
    const m = compareMetas[i];
    if (!m || !checkTarget(m.baseInterval, interval).ok) return null;
    return {
      datasetId: m.id,
      kind: 'line',
      interval,
      // Calendar buckets, so they line up with the anchor's by date (design/09 §6.1).
      alignment: 'calendar',
      priceSource: c.line.priceSource,
      smoothing: c.line.smoothing,
      smoothInLogSpace: c.line.smoothInLogSpace,
    };
  });
  return { anchor, compares, raisedFor };
}

/** Minimum slot widths (design/04 §1.1, §3.2). */
export const LINE_MIN_SLOT_PX = 0.5;
export const CANDLE_MIN_READABLE_PX = 3;
export const MAX_BAR_SPACE_PX = 160;
