import { describe, expect, it } from 'vitest';
import { anchorOf, chartView, moveSeries, newPriceSeries, newWindow, paneShares, setPaneHeights, setScale, setVolume, volumeOf, type WindowSpec } from '@/core/model/spec';
import { DEFAULT_SPEC_V1, normaliseSpecV1, type ChartSpecV1 } from '@/core/model/legacy';
import {
  HANDOFF_TTL_MS,
  dataLabel,
  decodeHandoff,
  docData,
  encodeHandoff,
  newWorkspace,
  parseWorkspace,
  refFromOrigin,
  sameData,
} from '@/core/model/workspace';
import { contentOf, useWorkspace } from '@/state/workspace';

const massive = { kind: 'massive' as const, ticker: 'SPY', multiplier: 1, timespan: 'day' as const, years: 5 };
const v1 = (patch: Partial<ChartSpecV1>): ChartSpecV1 => ({ ...DEFAULT_SPEC_V1, ...patch });

describe('workspace documents', () => {
  it('round-trips through JSON', () => {
    const doc = newWorkspace('Mine', newWindow({ price: newPriceSeries({ display: 'line', data: massive }), volume: 'log' }), 1000);
    const r = parseWorkspace(JSON.parse(JSON.stringify(doc)));
    expect(r).toEqual({ ok: true, doc, upgraded: false });
  });

  it('upgrades the pre-workspace localStorage value', () => {
    const legacy = { state: { spec: { ...DEFAULT_SPEC_V1, data: undefined, scale: 'log', timeFrame: { preset: '5Y' } } }, version: 1 };
    const r = parseWorkspace(legacy);
    expect(r.ok && r.upgraded).toBe(true);
    if (r.ok) {
      expect(r.doc.version).toBe(2);
      expect(r.doc.windows).toHaveLength(1);
      expect(chartView(r.doc.windows[0])).toMatchObject({ scale: 'log', timeFrame: { preset: '5Y' }, data: null });
      expect(r.doc.name).toBe('Untitled workspace');
    }
  });

  it('fills v1 defaults, drops bad values and keeps good ones', () => {
    const spec = normaliseSpecV1({
      chartType: 'pie',
      scale: 'percent',
      timeFrame: { from: 1, to: 2 },
      line: { width: 3 },
      data: { kind: 'massive', ticker: 'AAPL' },
      extra: 'ignored',
    });
    expect(spec.chartType).toBe('candle');
    expect(spec.scale).toBe('percent');
    expect(spec.timeFrame).toEqual(DEFAULT_SPEC_V1.timeFrame);
    expect(spec.line).toEqual({ ...DEFAULT_SPEC_V1.line, width: 3 });
    expect(spec.data).toBeNull();
    expect('extra' in spec).toBe(false);
    expect(normaliseSpecV1({ timeFrame: { start: { year: 2020, day: 4 }, span: { count: 6, unit: 'month' } } }).timeFrame).toEqual({
      start: { year: 2020 },
      span: { count: 6, unit: 'month' },
    });
  });

  it('refuses files from a newer version and non-workspaces', () => {
    expect(parseWorkspace({ format: 'finaince.workspace', version: 3 })).toMatchObject({ ok: false, reason: expect.stringMatching(/newer version/) });
    expect(parseWorkspace({ hello: 1 }).ok).toBe(false);
    expect(parseWorkspace('nope').ok).toBe(false);
  });

  it('repairs a document with no windows or a bad active window', () => {
    const r = parseWorkspace({ format: 'finaince.workspace', version: 2, id: 'w-1', name: '  ', windows: [], activeWindowId: 'x' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.doc.windows).toHaveLength(1);
      expect(r.doc.activeWindowId).toBe(r.doc.windows[0].id);
      expect(r.doc.layout).toEqual({ kind: 'window', windowId: r.doc.windows[0].id });
      expect(r.doc.name).toBe('Untitled workspace');
    }
  });

  it('repairs windows: orphan volume, missing price series, bad layout and links', () => {
    const r = parseWorkspace({
      format: 'finaince.workspace',
      version: 2,
      windows: [
        { id: 'a', interval: { unit: 'fortnight', count: 1 }, panes: [{ id: 'p', series: [{ kind: 'volume', id: 'v', follows: 'gone' }] }] },
        { id: 'a', panes: [{ id: 'q', height: -1, series: [{ kind: 'price', id: 's', display: 'line', data: massive }] }] },
      ],
      layout: { kind: 'window', windowId: 'a' },
      links: [{ windowIds: ['a'] }],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [a, b] = r.doc.windows;
    expect(b.id).not.toBe('a'); // duplicate ids are renamed
    expect(a.interval).toBe('base');
    // Nothing valid left: the default price and volume panes, the volume following the new price series.
    expect(anchorOf(a)).not.toBeNull();
    expect(volumeOf(a, anchorOf(a)!.id)).not.toBeNull();
    expect(b.panes[0].height).toBeGreaterThan(0);
    expect(anchorOf(b)).toMatchObject({ id: 's', display: 'line', data: massive });
    expect(r.doc.layout).toMatchObject({ kind: 'split', dir: 'row', children: [{ windowId: a.id }, { windowId: b.id }] });
    expect(r.doc.links).toEqual([]);
  });
});

describe('upgrade from format v1 (design/09 §9.1)', () => {
  const doc1 = (charts: { id: string; spec: unknown }[], activeChartId?: string) => ({
    format: 'finaince.workspace',
    version: 1,
    id: 'w-old',
    name: 'Old',
    createdAt: 5,
    updatedAt: 6,
    layout: { kind: 'single' },
    charts,
    activeChartId,
  });

  it('maps every chart setting to the window and its series', () => {
    const spec = v1({
      data: massive,
      datasetId: 'ds-spy',
      chartType: 'candle',
      timeFrame: { start: { year: 2020, month: 3 }, span: { count: 2, unit: 'year' } },
      candle: { interval: { unit: 'week', count: 2 }, alignment: 'rollingLast', style: 'ohlc', showIncomplete: false },
      line: { ...DEFAULT_SPEC_V1.line, step: 'auto', width: 4, smoothing: { method: 'ema', span: 9 } },
      volume: 'log',
      scale: 'percent',
      showGaps: true,
      displayZone: 'utc',
      grid: false,
    });
    const r = parseWorkspace(doc1([{ id: 'c-1', spec }], 'c-1'));
    expect(r.ok && r.upgraded).toBe(true);
    if (!r.ok) return;
    expect(r.doc).toMatchObject({ version: 2, id: 'w-old', name: 'Old', createdAt: 5, updatedAt: 6, activeWindowId: 'c-1', links: [] });
    expect(r.doc.layout).toEqual({ kind: 'window', windowId: 'c-1' });
    const w = r.doc.windows[0];
    expect(w).toMatchObject({
      id: 'c-1',
      timeFrame: spec.timeFrame,
      interval: { unit: 'week', count: 2 },
      alignment: 'rollingLast',
      showGaps: true,
      displayZone: 'utc',
      grid: false,
      annotations: [],
    });
    const price = anchorOf(w)!;
    expect(price).toMatchObject({ data: massive, datasetId: 'ds-spy', display: 'candle', candle: { style: 'ohlc', showIncomplete: false } });
    expect(price.line).toEqual({ ...DEFAULT_SPEC_V1.line, step: undefined, width: 4, smoothing: { method: 'ema', span: 9 } } as unknown as typeof price.line);
    expect('step' in price.line).toBe(false);
    expect(w.panes).toHaveLength(2);
    expect(w.panes[0].scale).toEqual({ mode: 'percent', log: false });
    expect(w.panes[1].series).toEqual([expect.objectContaining({ kind: 'volume', follows: price.id, log: true })]);
    expect(chartView(w)).toMatchObject({ chartType: 'candle', volume: 'log', scale: 'percent' });
  });

  it('takes the interval from the chart type that was showing', () => {
    const line = parseWorkspace(doc1([{ id: 'c', spec: v1({ chartType: 'line', candle: { ...DEFAULT_SPEC_V1.candle, interval: { unit: 'month', count: 1 } } }) }]));
    expect(line.ok && line.doc.windows[0].interval).toBe('auto');
    const candle = parseWorkspace(doc1([{ id: 'c', spec: v1({ chartType: 'candle', line: { ...DEFAULT_SPEC_V1.line, step: { unit: 'day', count: 3 } } }) }]));
    expect(candle.ok && candle.doc.windows[0].interval).toBe('base');
  });

  it('maps scales and turns volume off into no volume pane', () => {
    const scaleOf = (scale: ChartSpecV1['scale']) => {
      const r = parseWorkspace(doc1([{ id: 'c', spec: v1({ scale, volume: 'off' }) }]));
      if (!r.ok) throw new Error();
      expect(r.doc.windows[0].panes).toHaveLength(1);
      return r.doc.windows[0].panes[0].scale;
    };
    expect(scaleOf('linear')).toEqual({ mode: 'auto', log: false });
    expect(scaleOf('log')).toEqual({ mode: 'auto', log: true });
    expect(scaleOf('indexed100')).toEqual({ mode: 'indexed100', log: false });
  });

  it('puts several charts side by side and repairs the active chart', () => {
    const r = parseWorkspace(doc1([{ id: 'c-1', spec: v1({ data: massive }) }, { id: 'c-2', spec: v1({ chartType: 'line' }) }], 'nope'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.doc.windows.map((w) => w.id)).toEqual(['c-1', 'c-2']);
    expect(r.doc.activeWindowId).toBe('c-1');
    expect(r.doc.layout).toEqual({
      kind: 'split',
      dir: 'row',
      sizes: [0.5, 0.5],
      children: [
        { kind: 'window', windowId: 'c-1' },
        { kind: 'window', windowId: 'c-2' },
      ],
    });
    expect(docData(r.doc)).toEqual([massive]);
  });

  it('round-trips an upgraded document unchanged', () => {
    const r = parseWorkspace(doc1([{ id: 'c-1', spec: v1({ data: massive, scale: 'log', volume: 'log' }) }]));
    if (!r.ok) throw new Error();
    expect(parseWorkspace(JSON.parse(JSON.stringify(r.doc)))).toEqual({ ok: true, doc: r.doc, upgraded: false });
  });
});

describe('window edits', () => {
  it('show, hide and re-scale the volume pane', () => {
    const w: WindowSpec = newWindow({ volume: 'off' });
    const id = anchorOf(w)!.id;
    setVolume(w, id, 'log');
    expect(volumeOf(w, id)?.log).toBe(true);
    expect(chartView(w).volume).toBe('log');
    setVolume(w, id, 'linear');
    expect(w.panes).toHaveLength(2);
    expect(chartView(w).volume).toBe('linear');
    setVolume(w, id, 'off');
    expect(w.panes).toHaveLength(1);
    expect(chartView(w).volume).toBe('off');
  });

  it('move series between panes within the rules', () => {
    const w = newWindow();
    const price = anchorOf(w)!;
    const vol = volumeOf(w, price.id)!;
    const second = newPriceSeries({ id: 'second', display: 'line' });
    w.panes[0].series.push(second);
    expect(moveSeries(w, vol.id, w.panes[0].id)).toBe(false); // volume never shares a price pane
    expect(moveSeries(w, second.id, w.panes[1].id)).toBe(false);
    expect(moveSeries(w, second.id, 'nope')).toBe(false);
    expect(moveSeries(w, second.id, 'new')).toBe(true);
    expect(w.panes.map((p) => p.series.map((s) => s.id))).toEqual([[price.id], [vol.id], ['second']]);
    expect(w.panes[2].scale).toEqual({ mode: 'auto', log: false });
    expect(moveSeries(w, price.id, w.panes[2].id)).toBe(false); // the first pane keeps a price series
    expect(moveSeries(w, second.id, w.panes[0].id)).toBe(true);
    expect(w.panes).toHaveLength(2); // the emptied pane is removed
    expect(anchorOf(w)!.id).toBe(price.id);
    expect(moveSeries(w, price.id, w.panes[0].id)).toBe(false); // already there
  });

  it('store pane heights as shares', () => {
    const w = newWindow();
    const [a, b] = w.panes;
    setPaneHeights(w, { [a.id]: 300, [b.id]: 100 });
    expect(w.panes.map((p) => p.height)).toEqual([0.75, 0.25]);
    setPaneHeights(w, { [a.id]: 300 }); // incomplete measurements are ignored
    expect(w.panes.map((p) => p.height)).toEqual([0.75, 0.25]);
    w.panes[0].height = 3;
    w.panes[1].height = 1;
    expect(paneShares(w)).toEqual([0.75, 0.25]);
  });

  it('set the scale of the series pane', () => {
    const w = newWindow();
    const id = anchorOf(w)!.id;
    for (const mode of ['log', 'percent', 'indexed100', 'linear'] as const) {
      setScale(w, id, mode);
      expect(chartView(w).scale).toBe(mode);
    }
  });
});

describe('data references', () => {
  it('come from a dataset origin', () => {
    expect(refFromOrigin({ kind: 'file', name: 'a.csv', size: 1 }, 'ds1')).toEqual({ kind: 'local', datasetId: 'ds1', label: 'a.csv' });
    expect(refFromOrigin({ kind: 'url', url: '/samples/x.csv' }, 'ds2')).toEqual({ kind: 'sample', sample: 'us500' });
    expect(refFromOrigin({ kind: 'massive', ticker: 'SPY', multiplier: 1, timespan: 'day', fetchedAt: 0, years: 10 }, 'ds3')).toEqual({ ...massive, years: 10 });
  });

  it('compare by identity, not by history length', () => {
    expect(sameData(massive, { ...massive, years: 20 })).toBe(true);
    expect(sameData(massive, { ...massive, timespan: 'week' })).toBe(false);
    expect(sameData({ kind: 'sample', sample: 'us500' }, { kind: 'sample', sample: 'us500' })).toBe(true);
    expect(sameData(null, null)).toBe(false);
    expect(dataLabel(massive)).toBe('SPY · Massive');
  });
});

describe('hand-off between pages', () => {
  it('is valid for a minute only', () => {
    const raw = encodeHandoff({ data: { kind: 'sample', sample: 'us500' }, range: '6M', chartType: 'candle' }, 1_000_000);
    expect(decodeHandoff(raw, 1_000_000 + 1000)).toEqual({ data: { kind: 'sample', sample: 'us500' }, range: '6M', chartType: 'candle', name: undefined });
    expect(decodeHandoff(raw, 1_000_000 + HANDOFF_TTL_MS + 1)).toBeNull();
    expect(decodeHandoff('{bad', 0)).toBeNull();
    expect(decodeHandoff(JSON.stringify({ at: 5, data: { kind: 'evil' } }), 6)).toBeNull();
  });
});

describe('workspace store', () => {
  const content = (patch: Parameters<typeof newPriceSeries>[0]) => contentOf(newWindow({ id: 'win', price: newPriceSeries({ id: 's', ...patch }) }));
  const anchor = () => anchorOf(useWorkspace.getState().content.windows[0])!;

  it('opens with a fresh history and binds data without an undo step', () => {
    const ws = useWorkspace.getState();
    ws.open({ id: 'w', name: 'W', createdAt: 0, saved: true }, content({ data: massive }));
    useWorkspace.getState().update((d) => void (d.windows[0].grid = false));
    useWorkspace.getState().bind('win', 's', 'ds-spy');
    const s = useWorkspace.getState();
    expect(anchor().datasetId).toBe('ds-spy');
    expect(s.past).toHaveLength(1);
    expect(anchorOf(s.past[0].windows[0])!.datasetId).toBe('ds-spy'); // same data reference → same binding
    useWorkspace.getState().undo();
    expect(useWorkspace.getState().content.windows[0].grid).toBe(true);
    expect(anchor().datasetId).toBe('ds-spy');
  });

  it('does not rebind history entries that used other data', () => {
    const ws = useWorkspace.getState();
    ws.open({ id: 'w', name: 'W', createdAt: 0, saved: true }, content({ data: { kind: 'sample', sample: 'us500' }, datasetId: 'ds-sample' }));
    useWorkspace.getState().update((d) => {
      const s = anchorOf(d.windows[0] as WindowSpec)!;
      s.data = massive;
      s.datasetId = 'ds-spy';
    });
    useWorkspace.getState().bind('win', 's', 'ds-spy-2');
    expect(anchorOf(useWorkspace.getState().past[0].windows[0])!.datasetId).toBe('ds-sample');
    expect(anchor().datasetId).toBe('ds-spy-2');
  });
});
