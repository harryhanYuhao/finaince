import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { removeFromLayout, setSplitSizes, splitLayout, windowIds } from '@/core/model/layout';
import type { LayoutNode } from '@/core/model/spec';
import { BarFlag, emptySeries, type DatasetMeta, type Interval, type SessionSpec } from '@/core/model/types';
import { alignCompare, page, type Derived } from '@/pipeline/derive';
import { onScreenBars } from '@/render/klc/onScreen';
import { resolveWindow } from '@/pipeline/resolve';
import { addCompareSeries, chartView, newWindow } from '@/core/model/spec';
import { checkTarget } from '@/core/time/interval';

/** Every split has two or more children and sizes that are positive and sum to 1. */
function wellFormed(node: LayoutNode): boolean {
  if (node.kind === 'window') return true;
  const total = node.sizes.reduce((a, b) => a + b, 0);
  return node.children.length >= 2 && node.sizes.length === node.children.length && node.sizes.every((s) => s > 0) && Math.abs(total - 1) < 1e-9 && node.children.every(wellFormed);
}

/** Paths of every split in the tree. */
function splitPaths(node: LayoutNode, path: number[] = []): { path: number[]; n: number }[] {
  if (node.kind === 'window') return [];
  return [{ path, n: node.children.length }, ...node.children.flatMap((c, i) => splitPaths(c, [...path, i]))];
}

type Op = { kind: 'split'; target: number; dir: 'row' | 'column' } | { kind: 'close'; target: number } | { kind: 'size'; which: number; sizes: number[] };

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('split' as const), target: fc.nat(), dir: fc.constantFrom('row' as const, 'column' as const) }),
  fc.record({ kind: fc.constant('close' as const), target: fc.nat() }),
  fc.record({ kind: fc.constant('size' as const), which: fc.nat(), sizes: fc.array(fc.double({ min: 0.01, max: 10, noNaN: true }), { minLength: 1, maxLength: 5 }) }),
);

describe('layout tree (property)', () => {
  it('keeps every window exactly once and every split well formed, whatever the edits', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 40 }), (ops) => {
        let layout: LayoutNode = { kind: 'window', windowId: 'w0' };
        let next = 1;
        let expected = ['w0'];
        for (const o of ops) {
          const ids = windowIds(layout);
          if (o.kind === 'split') {
            const id = `w${next++}`;
            layout = splitLayout(layout, ids[o.target % ids.length], id, o.dir);
            expected.push(id);
          } else if (o.kind === 'close' && ids.length > 1) {
            const id = ids[o.target % ids.length];
            layout = removeFromLayout(layout, id)!;
            expected = expected.filter((x) => x !== id);
          } else if (o.kind === 'size') {
            const splits = splitPaths(layout);
            if (!splits.length) continue;
            const s = splits[o.which % splits.length];
            const sizes = Array.from({ length: s.n }, (_, i) => o.sizes[i % o.sizes.length]);
            layout = setSplitSizes(layout, s.path, sizes);
          }
          const now = windowIds(layout);
          expect(new Set(now).size).toBe(now.length);
          expect([...now].sort()).toEqual([...expected].sort());
          expect(wellFormed(layout)).toBe(true);
        }
      }),
      { numRuns: 300 },
    );
  });
});

const DAY = 86_400_000;
const UTC: SessionSpec = { timeZone: 'UTC', sessionOpenMinutes: 0 };
const daily: Interval = { unit: 'day', count: 1 };

function derived(key: string, days: number[], values: number[]): Derived {
  const bars = emptySeries(days.length, false);
  days.forEach((d, i) => {
    bars.time[i] = Date.UTC(2020, 0, 1) + d * DAY;
    bars.open[i] = bars.high[i] = bars.low[i] = bars.close[i] = values[i];
    bars.flags[i] = BarFlag.Complete;
  });
  return { key, interval: daily, bars, line: null, smooth: null, approx: false };
}

/** Strictly increasing day numbers with values. */
const series = fc
  .uniqueArray(fc.integer({ min: 0, max: 2000 }), { minLength: 1, maxLength: 120 })
  .chain((days) => fc.tuple(fc.constant([...days].sort((a, b) => a - b)), fc.array(fc.double({ min: 0.01, max: 1e6, noNaN: true }), { minLength: days.length, maxLength: days.length })));

describe('compare alignment (property)', () => {
  it('compared with itself, a series gets back its own values', () => {
    let n = 0;
    fc.assert(
      fc.property(series, ([days, values]) => {
        const d = derived(`["self${n++}"]`, days, values);
        expect(Array.from(alignCompare(d, UTC, 0, days.length, { d, session: UTC }))).toEqual(values);
      }),
      { numRuns: 200 },
    );
  });

  it('never invents values: each one is the source’s value on that day, or missing', () => {
    let n = 0;
    fc.assert(
      fc.property(series, series, ([aDays, aVals], [cDays, cVals]) => {
        const anchor = derived(`["a${n}"]`, aDays, aVals);
        const cmp = derived(`["c${n++}"]`, cDays, cVals);
        const byDay = new Map(cDays.map((d, i) => [d, cVals[i]]));
        const out = alignCompare(anchor, UTC, 0, aDays.length, { d: cmp, session: UTC });
        aDays.forEach((day, i) => {
          const want = byDay.get(day);
          if (want === undefined) expect(Number.isNaN(out[i])).toBe(true);
          else expect(out[i]).toBe(want);
        });
      }),
      { numRuns: 200 },
    );
  });

  it('pages line up compare columns with the bars they cover', () => {
    let n = 0;
    fc.assert(
      fc.property(series, fc.nat(), ([days, values], cut) => {
        const d = derived(`["pg${n++}"]`, days, values);
        const endBefore = d.bars.time[cut % days.length];
        const p = page(d, endBefore, 50, { session: UTC, series: [{ d, session: UTC }] });
        expect(p.compare![0].length).toBe(p.time.length);
        expect(Array.from(p.compare![0])).toEqual(Array.from(p.close));
      }),
      { numRuns: 150 },
    );
  });
});

describe('bars on screen (property)', () => {
  it('stay inside the data, first ≤ last, whatever KLineChart reports', () => {
    fc.assert(
      fc.property(fc.double({ min: -1e4, max: 1e4, noNaN: true }), fc.double({ min: -1e4, max: 1e4, noNaN: true }), fc.integer({ min: 1, max: 5000 }), (realFrom, realTo, length) => {
        const r = onScreenBars({ realFrom, realTo }, length)!;
        expect(r.first).toBeGreaterThanOrEqual(0);
        expect(r.last).toBeLessThan(length);
        expect(r.first).toBeLessThanOrEqual(r.last);
      }),
    );
  });
});

const INTERVALS: Interval[] = [
  { unit: 'minute', count: 1 },
  { unit: 'minute', count: 5 },
  { unit: 'minute', count: 7 },
  { unit: 'hour', count: 1 },
  { unit: 'hour', count: 4 },
  { unit: 'day', count: 1 },
  { unit: 'week', count: 1 },
  { unit: 'month', count: 1 },
];

function meta(id: string, baseInterval: Interval): DatasetMeta {
  return { id, baseInterval, range: { from: Date.UTC(2015, 0, 1), to: Date.UTC(2025, 0, 1) }, session: UTC } as unknown as DatasetMeta;
}

describe('one interval for every series (property)', () => {
  it('only builds intervals each series can make, and never goes finer than the anchor can', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...INTERVALS),
        fc.array(fc.option(fc.constantFrom(...INTERVALS), { nil: null }), { maxLength: 4 }),
        fc.constantFrom<'auto' | 'base'>('auto', 'base'),
        fc.integer({ min: 100, max: 3000 }),
        (anchorBase, compareBases, interval, width) => {
          const w = newWindow({ patch: { interval, timeFrame: { preset: 'MAX' } } });
          compareBases.forEach((_, i) => addCompareSeries(w, null, `c${i}`));
          const metas = compareBases.map((b, i) => (b ? meta(`c${i}`, b) : null));
          const r = resolveWindow(chartView(w), meta('a', anchorBase), metas, width);
          expect(checkTarget(anchorBase, r.anchor.interval).ok).toBe(true);
          r.compares.forEach((c, i) => {
            if (!c) return;
            expect(c.interval).toEqual(r.anchor.interval);
            expect(checkTarget(metas[i]!.baseInterval, c.interval).ok).toBe(true);
          });
        },
      ),
      { numRuns: 300 },
    );
  });
});
