import { describe, expect, it } from 'vitest';
import { onScreenBars, relabelRange } from '@/render/klc/onScreen';

describe('bars on screen (spike-notes 9.4)', () => {
  it('use realFrom/realTo, not the buffered from/to', () => {
    // Measured in the spike: from 9902 (off screen), realFrom 9910, realTo 10009 past 10,000 bars.
    expect(onScreenBars({ realFrom: 9910, realTo: 10009 }, 10_000)).toEqual({ first: 9910, last: 9999 });
  });

  it('clamp to the data at both ends', () => {
    expect(onScreenBars({ realFrom: -12, realTo: 40 }, 100)).toEqual({ first: 0, last: 39 });
    expect(onScreenBars({ realFrom: 150, realTo: 200 }, 100)).toEqual({ first: 99, last: 99 });
    expect(onScreenBars({ realFrom: 10, realTo: 10 }, 100)).toEqual({ first: 10, last: 10 });
    expect(onScreenBars({ realFrom: 0, realTo: 5 }, 0)).toBeNull();
  });

  it('count edge bars only when their centre is on screen', () => {
    // 10 px bars, bar i centred at (i - 100) * 10 - 3: bar 100 is cut at the left edge.
    const centre = { x: (i: number) => (i - 100) * 10 - 3, width: 500 };
    expect(onScreenBars({ realFrom: 100, realTo: 152 }, 1000, centre)).toEqual({ first: 101, last: 150 });
    expect(onScreenBars({ realFrom: 100, realTo: 152 }, 1000)).toEqual({ first: 100, last: 151 });
    // A single bar is kept even if its centre is off screen.
    expect(onScreenBars({ realFrom: 100, realTo: 101 }, 1000, centre)).toEqual({ first: 100, last: 100 });
  });
});

describe('re-based axis labels', () => {
  const range = { from: 90, to: 120, range: 30, realFrom: 90, realTo: 120, realRange: 30, displayFrom: 90, displayTo: 120, displayRange: 30 };

  it('keep price units and relabel as percent or index', () => {
    const pct = relabelRange(range, (p) => (p / 100 - 1) * 100);
    expect(pct).toMatchObject({ from: 90, to: 120, range: 30 });
    expect(pct.realFrom).toBeCloseTo(-10);
    expect(pct.realTo).toBeCloseTo(20);
    expect(pct.displayRange).toBeCloseTo(30);
    const idx = relabelRange(range, (p) => (p / 100) * 100);
    expect([idx.realFrom, idx.realTo]).toEqual([90, 120]);
  });
});
