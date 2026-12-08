import { describe, expect, it } from 'vitest';
import type { Chart, KLineData } from 'klinecharts';
import { cmpAt, rebase, screenBase, visibleBars } from '@/render/klc/rebase';

/**
 * Just enough of a KLineChart chart: `bars` with `close`, `line` and compare columns, drawn 10 px
 * apart with bar `offset` centred at x = -3 (cut in half by the left edge), 500 px wide.
 */
function fakeChart(bars: Partial<KLineData>[], realFrom: number, realTo: number, offset = realFrom): Chart {
  const list = bars.map((b, i) => ({ timestamp: i, open: 1, high: 1, low: 1, close: 1, ...b })) as KLineData[];
  return {
    getDataList: () => list,
    getVisibleRange: () => ({ from: Math.max(0, realFrom - 8), to: Math.min(list.length, realTo), realFrom, realTo }),
    getSize: () => ({ width: 500, height: 300, left: 0, top: 0, right: 0, bottom: 0 }),
    convertToPixel: (p: { dataIndex?: number }) => ({ x: ((p.dataIndex ?? 0) - offset) * 10 - 3, y: 0 }),
  } as unknown as Chart;
}

const bar = (close: number, cmp?: number[], line?: number) => ({ close, cmp, line });

describe('re-basing helpers (design/09 §7.2)', () => {
  it('skip an edge bar cut in half: its centre is off screen', () => {
    const chart = fakeChart([bar(1), bar(2), bar(3), bar(4)], 1, 4);
    expect(visibleBars(chart)).toEqual({ first: 2, last: 3 });
    expect(screenBase(chart)).toBe(3);
  });

  it('base the anchor on its line value where there is one (line charts)', () => {
    const chart = fakeChart([bar(10, undefined, 12), bar(20, undefined, 22)], 0, 2, -1);
    expect(screenBase(chart)).toBe(12);
  });

  it('give no base without data or with a zero', () => {
    expect(screenBase(fakeChart([], 0, 0))).toBeNull();
    expect(screenBase(fakeChart([bar(0), bar(1)], 0, 2, -1))).toBeNull();
    expect(rebase(fakeChart([], 0, 0), [0])).toBeNull();
  });

  it('base each series on its first value on screen; a later start uses its own first', () => {
    const chart = fakeChart([bar(100, [50, NaN]), bar(101, [51, NaN]), bar(102, [52, 7]), bar(103, [53, 8])], 0, 4, -1);
    expect(rebase(chart, [0, 1])).toEqual({ anchorBase: 100, bases: [50, 7], blocked: [false, false] });
  });

  it('block a series with a value at or below zero on screen', () => {
    const chart = fakeChart([bar(100, [2, 5]), bar(101, [-1, 6]), bar(102, [3, 0])], 0, 3, -1);
    expect(rebase(chart, [0, 1])!.blocked).toEqual([true, true]);
    // Off screen, it doesn't matter.
    const later = fakeChart([bar(100, [-5]), bar(101, [-1]), bar(102, [3]), bar(103, [4])], 1, 4);
    expect(rebase(later, [0])).toEqual({ anchorBase: 102, bases: [3], blocked: [false] });
  });

  it('read compare columns, treating missing and non-finite values as none', () => {
    const k = { cmp: [1, NaN, Infinity] } as unknown as KLineData;
    expect([cmpAt(k, 0), cmpAt(k, 1), cmpAt(k, 2), cmpAt(k, 3), cmpAt(undefined, 0), cmpAt(k, -1)]).toEqual([1, null, null, null, null, null]);
  });
});
