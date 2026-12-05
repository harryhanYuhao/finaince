import { describe, expect, it } from 'vitest';
import { BarFlag, emptySeries, type Interval, type SessionSpec } from '@/core/model/types';
import { alignCompare, alignKey, page, type Derived } from '@/pipeline/derive';
import { resolveWindow } from '@/pipeline/resolve';
import {
  addCompareSeries,
  anchorOf,
  chartView,
  compareSeriesOf,
  MAX_COMPARE,
  moveSeries,
  newWindow,
  removeSeries,
  setScale,
  volumeOf,
} from '@/core/model/spec';

const DAY = 86_400_000;
const daily: Interval = { unit: 'day', count: 1 };
/** New York, trading day starting 17:00 the evening before (the US 500 sample's session). */
const NY_EVENING: SessionSpec = { timeZone: 'America/New_York', sessionOpenMinutes: 17 * 60 };
const UTC: SessionSpec = { timeZone: 'UTC', sessionOpenMinutes: 0 };

function derived(key: string, times: number[], closes: number[], interval: Interval = daily): Derived {
  const bars = emptySeries(times.length, false);
  times.forEach((t, i) => {
    bars.time[i] = t;
    bars.open[i] = bars.high[i] = bars.low[i] = bars.close[i] = closes[i];
    bars.flags[i] = BarFlag.Complete;
  });
  return { key, interval, bars, line: null, smooth: null, approx: false };
}

// Trading days 2024-03-04 (Mon) … 2024-03-08 (Fri).
const mon = Date.UTC(2024, 2, 4);
const days = [0, 1, 2, 3, 4].map((i) => mon + i * DAY);
// The anchor's bars open at 17:00 New York the evening before (22:00 UTC in March, before DST).
const anchor = derived(
  '["a"]',
  days.map((d) => d - 2 * 3_600_000),
  [100, 101, 102, 103, 104],
);

describe('compare alignment (design/09 §6)', () => {
  it('matches daily bars by trading date across sessions', () => {
    expect(alignKey(anchor.bars.time[0], daily, NY_EVENING)).toBe(alignKey(days[0], daily, UTC));
  });

  it("follows the anchor's bars: holes stay empty, extra compare bars are left out", () => {
    // Gold-like source at 00:00 UTC: no Wednesday bar, plus a Saturday bar the anchor doesn't have.
    const cmp = derived('["c"]', [days[0], days[1], days[3], days[4], days[4] + DAY], [10, 11, 13, 14, 99]);
    const out = alignCompare(anchor, NY_EVENING, 0, 5, { d: cmp, session: UTC });
    expect(Array.from(out)).toEqual([10, 11, NaN, 13, 14]);
  });

  it('uses the smoothed line, then the line, then the close', () => {
    const cmp = derived('["s"]', days, [1, 2, 3, 4, 5]);
    cmp.line = new Float64Array([10, 20, 30, 40, 50]);
    cmp.smooth = new Float64Array([NaN, NaN, 33, 44, 55]);
    expect(Array.from(alignCompare(anchor, NY_EVENING, 0, 5, { d: cmp, session: UTC }))).toEqual([10, 20, 33, 44, 55]);
  });

  it('pages carry one column per compare series, NaN for a missing one', () => {
    const cmp = derived('["p"]', days, [5, 6, 7, 8, 9]);
    const p = page(anchor, null, 3, { session: NY_EVENING, series: [{ d: cmp, session: UTC }, null] });
    expect(p.time).toHaveLength(3);
    expect(Array.from(p.compare![0])).toEqual([7, 8, 9]);
    expect(Array.from(p.compare![1]).every(Number.isNaN)).toBe(true);
    expect(page(anchor, null, 3).compare).toBeNull();
  });

  it('matches intraday bars by absolute time', () => {
    const hour: Interval = { unit: 'hour', count: 1 };
    const t = Date.UTC(2024, 2, 4, 14, 30);
    expect(alignKey(t, hour, NY_EVENING)).toBe(alignKey(Date.UTC(2024, 2, 4, 14, 0), hour, UTC));
    expect(alignKey(t, hour, UTC)).not.toBe(alignKey(t + 3_600_000, hour, UTC));
  });
});

describe('compare series in a window', () => {
  const ref = (n: number) => ({ kind: 'local' as const, datasetId: `ds${n}`, label: `f${n}.csv` });

  it('are lines in the first pane, each in its own colour, up to the maximum', () => {
    const w = newWindow();
    const added = Array.from({ length: MAX_COMPARE + 1 }, (_, i) => addCompareSeries(w, ref(i), `ds${i}`));
    expect(added.at(-1)).toBeNull();
    const cmp = compareSeriesOf(w);
    expect(cmp).toHaveLength(MAX_COMPARE);
    expect(new Set(cmp.map((s) => s.color)).size).toBe(MAX_COMPARE);
    expect(cmp.every((s) => s.display === 'line' && w.panes[0].series.includes(s))).toBe(true);
    // A freed colour is reused.
    const freed = cmp[1].color;
    removeSeries(w, cmp[1].id);
    expect(addCompareSeries(w, ref(9), 'ds9')!.color).toBe(freed);
  });

  it('switch the first pane to percent automatically, or indexed 100 when chosen', () => {
    const w = newWindow();
    expect(chartView(w).scale).toBe('linear');
    const s = addCompareSeries(w, ref(1), 'ds1')!;
    expect(chartView(w).scale).toBe('percent');
    expect(chartView(w).compares).toEqual([expect.objectContaining({ id: s.id, datasetId: 'ds1', paneIndex: 0 })]);
    setScale(w, anchorOf(w)!.id, 'log');
    expect(chartView(w).scale).toBe('percent'); // log isn't combined with re-based series yet
    setScale(w, anchorOf(w)!.id, 'indexed100');
    expect(chartView(w).scale).toBe('indexed100');
    // Moved to its own pane, the anchor's pane is back to its own scale.
    setScale(w, anchorOf(w)!.id, 'linear');
    expect(moveSeries(w, s.id, 'new')).toBe(true);
    expect(chartView(w).scale).toBe('linear');
    expect(chartView(w).compares[0].paneIndex).toBe(2);
  });

  it('remove a series with its volume and empty pane, never the anchor', () => {
    const w = newWindow();
    const s = addCompareSeries(w, ref(1), 'ds1')!;
    moveSeries(w, s.id, 'new');
    w.panes[2].series.push({ kind: 'volume', id: 'v2', follows: s.id, log: false });
    expect(removeSeries(w, anchorOf(w)!.id)).toBe(false);
    expect(removeSeries(w, s.id)).toBe(true);
    expect(w.panes).toHaveLength(2);
    expect(volumeOf(w, anchorOf(w)!.id)).not.toBeNull();
    expect(removeSeries(w, 'nope')).toBe(false);
  });
});

describe('one interval for every series (design/09 §6.2)', () => {
  const meta = (id: string, base: Interval) =>
    ({ id, baseInterval: base, range: { from: 0, to: 400 * DAY }, session: UTC }) as unknown as import('@/core/model/types').DatasetMeta;
  const dailyMeta = meta('d', daily);
  const weeklyMeta = meta('w', { unit: 'week', count: 1 });
  const hourlyMeta = meta('h', { unit: 'hour', count: 1 });

  function viewWith(n: number) {
    const w = newWindow({ patch: { interval: 'base', timeFrame: { preset: 'MAX' } } });
    for (let i = 0; i < n; i++) addCompareSeries(w, null, `c${i}`);
    return chartView(w);
  }

  it("raises the interval to a coarser compare series' data", () => {
    const r = resolveWindow(viewWith(1), dailyMeta, [weeklyMeta], 1000);
    expect(r.anchor.interval).toEqual({ unit: 'week', count: 1 });
    expect(r.compares[0]).toMatchObject({ datasetId: 'w', kind: 'line', interval: { unit: 'week', count: 1 }, alignment: 'calendar' });
    expect(r.raisedFor).toEqual(['w']);
  });

  it('builds finer compare data up to the anchor interval', () => {
    const r = resolveWindow(viewWith(1), dailyMeta, [hourlyMeta], 1000);
    expect(r.anchor.interval).toEqual(daily);
    expect(r.compares[0]?.interval).toEqual(daily);
    expect(r.raisedFor).toEqual([]);
  });

  it("leaves out series that aren't loaded or can't be built", () => {
    // Hourly anchor, weekly compare data: the anchor can be built weekly, so the window goes weekly.
    expect(resolveWindow(viewWith(1), hourlyMeta, [weeklyMeta], 1000).anchor.interval).toEqual({ unit: 'week', count: 1 });
    // A 7-minute source can't be built into days, and days can't become 7 minutes.
    const odd = meta('o', { unit: 'minute', count: 7 });
    const r = resolveWindow(viewWith(2), dailyMeta, [null, odd], 1000);
    expect(r.compares).toEqual([null, null]);
    expect(r.anchor.interval).toEqual(daily);
  });
});
