import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { MAX_SPAN_COUNT, SMOOTHING_LIMITS, parseCandleSettings, parseInterval, parseLineSettings, parseSmoothing, parseTimeFrame } from '@/core/model/validate';
import { DEFAULT_CANDLE, DEFAULT_LINE, chartView, priceSeriesOf, type TimeFrame } from '@/core/model/spec';
import { parseWorkspace } from '@/core/model/workspace';
import { SMOOTHERS } from '@/core/transforms/smoothing';
import { PRICE_SOURCE_LABEL } from '@/core/transforms/priceSource';

const FALLBACK: TimeFrame = { preset: '1Y' };

describe('smoothing from files', () => {
  it('drops unknown methods instead of crashing the legend', () => {
    expect(parseSmoothing({ method: 'evil' })).toEqual({ method: 'none' });
    expect(parseSmoothing('sma')).toEqual({ method: 'none' });
    expect(parseSmoothing(null)).toEqual({ method: 'none' });
  });

  it('clamps parameters to the settings panel ranges', () => {
    // A huge sigma would make the worker build an enormous kernel.
    expect(parseSmoothing({ method: 'gaussian', sigma: 1e9, edge: 'x' })).toEqual({ method: 'gaussian', sigma: 50, edge: 'trim' });
    expect(parseSmoothing({ method: 'sma', window: 0 })).toEqual({ method: 'sma', window: 2 });
    expect(parseSmoothing({ method: 'wma', window: 12.6 })).toEqual({ method: 'wma', window: 13 });
    expect(parseSmoothing({ method: 'ema', span: 'x' })).toEqual({ method: 'ema', span: 20 });
  });

  it('keeps Savitzky–Golay windows odd and orders 2–4', () => {
    expect(parseSmoothing({ method: 'savgol', window: 20, order: 3, edge: 'shrink' })).toEqual({ method: 'savgol', window: 21, order: 3, edge: 'shrink' });
    expect(parseSmoothing({ method: 'savgol', window: 1000, order: 9 })).toEqual({ method: 'savgol', window: 201, order: 2, edge: 'trim' });
    expect(parseSmoothing({ method: 'savgol', window: 1 })).toMatchObject({ window: 5 });
  });
});

describe('line and candle settings from files', () => {
  it('replace every invalid field with the default', () => {
    expect(parseLineSettings({ smoothing: { method: 'evil' }, width: 99, style: 'bogus', priceSource: 'x', showRawGhost: 'yes', smoothInLogSpace: 1 }, DEFAULT_LINE)).toEqual({
      ...DEFAULT_LINE,
      smoothing: { method: 'none' },
    });
    expect(parseCandleSettings({ style: 'pie', showIncomplete: 3 }, DEFAULT_CANDLE)).toEqual(DEFAULT_CANDLE);
  });

  it('keep valid fields and drop unknown ones', () => {
    const line = parseLineSettings({ priceSource: 'hlc3', width: 3, style: 'step', smoothing: { method: 'ema', span: 9 }, extra: 1 }, DEFAULT_LINE);
    expect(line).toEqual({ ...DEFAULT_LINE, priceSource: 'hlc3', width: 3, style: 'step', smoothing: { method: 'ema', span: 9 } });
    expect('extra' in line).toBe(false);
    expect(parseCandleSettings({ style: 'ohlc', showIncomplete: false }, DEFAULT_CANDLE)).toEqual({ style: 'ohlc', showIncomplete: false });
  });
});

describe('time frames from files', () => {
  it('keep presets and valid custom ranges', () => {
    expect(parseTimeFrame({ preset: '5Y' }, FALLBACK)).toEqual({ preset: '5Y' });
    expect(parseTimeFrame({ start: { year: 2020, month: 2, day: 29 }, span: { count: 6, unit: 'month' } }, FALLBACK)).toEqual({
      start: { year: 2020, month: 2, day: 29 },
      span: { count: 6, unit: 'month' },
    });
  });

  it('drop days that do not exist and days without a month', () => {
    expect(parseTimeFrame({ start: { year: 2021, month: 2, day: 29 }, span: { count: 1, unit: 'year' } }, FALLBACK)).toEqual({ start: { year: 2021, month: 2 }, span: { count: 1, unit: 'year' } });
    expect(parseTimeFrame({ start: { year: 2020, month: 13, day: 40 }, span: { count: 2, unit: 'week' } }, FALLBACK)).toEqual({ start: { year: 2020 }, span: { count: 2, unit: 'week' } });
    expect(parseTimeFrame({ start: { year: 2020, day: 4 }, span: { count: 2, unit: 'week' } }, FALLBACK)).toEqual({ start: { year: 2020 }, span: { count: 2, unit: 'week' } });
  });

  it('reject empty or backwards spans, unknown units and far-off years', () => {
    for (const bad of [
      { start: { year: 2020 }, span: { count: -5, unit: 'month' } },
      { start: { year: 2020 }, span: { count: 0, unit: 'month' } },
      { start: { year: 2020 }, span: { count: 3, unit: 'fortnight' } },
      { start: { year: 99999 }, span: { count: 3, unit: 'day' } },
      { start: { year: 'x' }, span: { count: 3, unit: 'day' } },
      { from: 1, to: 2 },
      'MAX',
    ]) {
      expect(parseTimeFrame(bad, FALLBACK)).toBe(FALLBACK);
    }
    expect(parseTimeFrame({ start: { year: 2000 }, span: { count: 1e9, unit: 'day' } }, FALLBACK)).toMatchObject({ span: { count: MAX_SPAN_COUNT } });
  });
});

describe('intervals from files', () => {
  it('accept base, auto and whole positive intervals', () => {
    expect(parseInterval('auto')).toBe('auto');
    expect(parseInterval('auto', false)).toBe('base');
    expect(parseInterval({ unit: 'week', count: 2.9 })).toEqual({ unit: 'week', count: 2 });
    expect(parseInterval({ unit: 'minute', count: 1e9 })).toEqual({ unit: 'minute', count: 1000 });
    expect(parseInterval({ unit: 'fortnight', count: 1 })).toBe('base');
    expect(parseInterval({ unit: 'day', count: 0 })).toBe('base');
  });
});

describe('imported workspaces (property tests)', () => {
  /** Anything JSON can hold, biased towards workspace-shaped objects. */
  const junk = fc.jsonValue({ maxDepth: 5 });
  const windowish = fc.record(
    {
      id: fc.oneof(fc.string(), fc.constant('w')),
      interval: junk,
      alignment: junk,
      timeFrame: fc.oneof(junk, fc.record({ start: fc.record({ year: fc.integer(), month: fc.integer(), day: fc.integer() }), span: fc.record({ count: fc.double(), unit: fc.string() }) })),
      panes: fc.array(
        fc.record({
          id: fc.string(),
          height: junk,
          scale: junk,
          series: fc.array(
            fc.oneof(
              fc.record({ kind: fc.constant('price'), id: fc.string(), display: junk, line: fc.oneof(junk, fc.record({ smoothing: junk, width: junk, style: junk })), candle: junk, data: junk }),
              fc.record({ kind: fc.constant('volume'), id: fc.string(), follows: fc.string(), log: junk }),
              junk,
            ),
            { maxLength: 4 },
          ),
        }),
        { maxLength: 4 },
      ),
      annotations: fc.array(junk, { maxLength: 3 }),
    },
    { requiredKeys: [] },
  );
  const docish = fc.record(
    { format: fc.constant('finaince.workspace'), version: fc.constantFrom(1, 2, 3, 'x'), windows: fc.array(windowish, { maxLength: 4 }), charts: junk, layout: junk, links: junk, activeWindowId: junk, name: junk },
    { requiredKeys: ['format'] },
  );

  it('never throw, and every setting comes back valid', () => {
    fc.assert(
      fc.property(fc.oneof(junk, docish), (input) => {
        const r = parseWorkspace(input);
        if (!r.ok) return;
        expect(r.doc.windows.length).toBeGreaterThan(0);
        for (const w of r.doc.windows) {
          const v = chartView(w);
          expect(['candle', 'line']).toContain(v.chartType);
          for (const s of priceSeriesOf(w)) {
            const sm = s.line.smoothing;
            expect(SMOOTHERS[sm.method]).toBeDefined();
            if ('window' in sm) expect(sm.window).toBeLessThanOrEqual(SMOOTHING_LIMITS.savgolWindow[1]);
            if ('sigma' in sm) expect(sm.sigma).toBeLessThanOrEqual(SMOOTHING_LIMITS.sigma[1]);
            expect(PRICE_SOURCE_LABEL[s.line.priceSource]).toBeDefined();
            expect([1, 2, 3, 4]).toContain(s.line.width);
            expect(['candle_solid', 'candle_stroke', 'ohlc']).toContain(s.candle.style);
          }
          if ('start' in w.timeFrame) expect(w.timeFrame.span.count).toBeGreaterThanOrEqual(1);
          // Every drawing is in one of the window's panes.
          for (const a of w.annotations) expect(w.panes.some((p) => p.id === a.paneId)).toBe(true);
        }
      }),
      { numRuns: 400 },
    );
  });

  it('are stable: parsing a parsed document changes nothing', () => {
    fc.assert(
      fc.property(docish, (input) => {
        const r = parseWorkspace(input, 1000);
        if (!r.ok) return;
        const again = parseWorkspace(JSON.parse(JSON.stringify(r.doc)), 1000);
        expect(again).toEqual({ ok: true, doc: r.doc, upgraded: false });
      }),
      { numRuns: 300 },
    );
  });
});
