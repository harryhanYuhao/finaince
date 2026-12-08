import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isLinked, windowIds } from '@/core/model/layout';
import { addCompareSeries, anchorOf, newPriceSeries, newWindow, priceSeriesOf, type WindowSpec } from '@/core/model/spec';
import { contentOf, updateWindow, useWorkspace, windowSpec } from '@/state/workspace';
import { patchWindow, useWindows, windowState } from '@/state/windows';
import { MIN_WINDOW, applyPreset, canSplit, closeWindow, setLayoutSizes, setWindowLinked, splitWindow, toggleMaximise } from '@/features/workspace/windowActions';

const massive = { kind: 'massive' as const, ticker: 'SPY', multiplier: 1, timespan: 'day' as const, years: 5 };

function reset(w: WindowSpec = newWindow({ id: 'a' })) {
  useWorkspace.getState().open({ id: 'ws', name: 'WS', createdAt: 0, saved: true }, contentOf(w));
  useWindows.setState({ activeId: w.id, byId: {}, maximised: null });
}

const ws = () => useWorkspace.getState();
const ids = () => windowIds(ws().content.layout);

beforeEach(() => reset());

describe('splitting (design/09 §2.1)', () => {
  it('copies the window next to it, links their crosshairs and activates the copy', () => {
    updateWindow((w) => void (w.timeFrame = { preset: '5Y' }), { windowId: 'a' });
    splitWindow('row', 'a');
    const [a, b] = ids();
    expect(a).toBe('a');
    expect(ws().content.windows).toHaveLength(2);
    expect(windowSpec(b)!.timeFrame).toEqual({ preset: '5Y' });
    expect(ws().content.layout).toMatchObject({ kind: 'split', dir: 'row' });
    expect(isLinked(ws().content.links, 'crosshair', a) && isLinked(ws().content.links, 'crosshair', b)).toBe(true);
    expect(useWindows.getState().activeId).toBe(b);
  });

  it('is one undo step', () => {
    splitWindow('column', 'a');
    ws().undo();
    expect(ws().content.windows.map((w) => w.id)).toEqual(['a']);
    expect(ws().content.links).toEqual([]);
    ws().redo();
    expect(ws().content.windows).toHaveLength(2);
  });

  it('stops at the window limit and the minimum size', () => {
    patchWindow('a', { size: { width: MIN_WINDOW.width * 2 - 2, height: MIN_WINDOW.height * 2 } });
    expect(canSplit('row', 'a')).toMatchObject({ ok: false, reason: expect.stringMatching(/narrow/) });
    expect(canSplit('column', 'a').ok).toBe(true);
    splitWindow('row', 'a');
    expect(ws().content.windows).toHaveLength(1); // refused
    for (let i = 0; i < 5; i++) splitWindow('column', useWindows.getState().activeId);
    expect(ws().content.windows).toHaveLength(4);
    expect(canSplit('column')).toMatchObject({ ok: false, reason: expect.stringMatching(/Up to 4/) });
  });
});

describe('closing', () => {
  it('gives the space to the neighbours, unlinks the window and drops its runtime state', () => {
    splitWindow('row', 'a');
    const b = useWindows.getState().activeId;
    patchWindow(b, { measuring: true });
    closeWindow(b);
    expect(ws().content.layout).toEqual({ kind: 'window', windowId: 'a' });
    expect(ws().content.links).toEqual([]);
    expect(useWindows.getState().activeId).toBe('a');
    expect(useWindows.getState().byId[b]).toBeUndefined();
  });

  it('never closes the last window', () => {
    closeWindow('a');
    expect(ws().content.windows).toHaveLength(1);
  });

  it('clears maximise', () => {
    splitWindow('row', 'a');
    toggleMaximise('a');
    expect(useWindows.getState().maximised).toBe('a');
    closeWindow(ids()[1]);
    expect(useWindows.getState().maximised).toBeNull();
  });
});

describe('presets', () => {
  it('fill a 2 × 2 grid with copies of the active window, all crosshair-linked', () => {
    applyPreset('grid');
    expect(ids()).toHaveLength(4);
    expect(ids()[0]).toBe('a');
    for (const id of ids()) expect(isLinked(ws().content.links, 'crosshair', id)).toBe(true);
  });

  it('do nothing when the preset has fewer slots than windows', () => {
    applyPreset('grid');
    const before = ws().content;
    applyPreset('row');
    expect(ws().content).toBe(before);
  });

  it('go back to one window in a single undo step', () => {
    applyPreset('grid');
    const grid = ws().content;
    useWindows.setState({ activeId: ids()[2] });
    const keep = ids()[2];
    applyPreset('single');
    expect(ids()).toEqual([keep]);
    expect(ws().content.links).toEqual([]);
    ws().undo();
    expect(ws().content).toBe(grid);
  });
});

describe('dividers, maximise and links', () => {
  it('coalesce a divider drag into one undo step', () => {
    vi.useFakeTimers();
    try {
      splitWindow('row', 'a');
      const steps = ws().past.length;
      setLayoutSizes([], [0.6, 0.4]);
      vi.advanceTimersByTime(100);
      setLayoutSizes([], [0.7, 0.3]);
      expect(ws().past.length).toBe(steps + 1);
      expect(ws().content.layout).toMatchObject({ sizes: [0.7, 0.3] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('maximise a window and activate it; again restores', () => {
    splitWindow('row', 'a');
    toggleMaximise('a');
    expect(useWindows.getState()).toMatchObject({ maximised: 'a', activeId: 'a' });
    toggleMaximise('a');
    expect(useWindows.getState().maximised).toBeNull();
  });

  it('link every window the first time, then one at a time', () => {
    applyPreset('grid');
    const [a, b] = ids();
    setWindowLinked('timeRange', true, a);
    for (const id of ids()) expect(isLinked(ws().content.links, 'timeRange', id)).toBe(true);
    setWindowLinked('timeRange', false, b);
    expect(isLinked(ws().content.links, 'timeRange', b)).toBe(false);
    expect(isLinked(ws().content.links, 'timeRange', a)).toBe(true);
  });
});

describe('workspace store', () => {
  it('unbinds a removed dataset everywhere, including undo history', () => {
    const w = newWindow({ id: 'a', price: newPriceSeries({ data: massive, datasetId: 'ds' }) });
    addCompareSeries(w, massive, 'ds');
    reset(w);
    splitWindow('row', 'a');
    const series = () => ws().content.windows.flatMap(priceSeriesOf);
    expect(series().every((s) => s.datasetId === 'ds')).toBe(true);
    ws().unbindDataset('ds');
    expect(series().every((s) => s.datasetId === null)).toBe(true);
    ws().undo();
    expect(ws().content.windows.flatMap(priceSeriesOf).every((s) => s.datasetId === null)).toBe(true);
    // Data references stay, so the data can be loaded again.
    expect(anchorOf(ws().content.windows[0])!.data).toEqual(massive);
  });

  it('binds one series without touching the same series id in another window', () => {
    reset(newWindow({ id: 'a', price: newPriceSeries({ id: 's', data: massive }) }));
    splitWindow('row', 'a');
    ws().bind('a', 's', 'ds1');
    expect(anchorOf(windowSpec('a')!)!.datasetId).toBe('ds1');
    expect(anchorOf(windowSpec(ids()[1])!)!.datasetId).toBeNull();
  });

  it('keeps runtime window state apart per window', () => {
    splitWindow('row', 'a');
    const b = ids()[1];
    patchWindow('a', { measuring: true });
    expect(windowState(b).measuring).toBe(false);
  });
});
