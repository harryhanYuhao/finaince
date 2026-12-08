import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ANNOTATION_STYLE, compareSeriesOf, newPriceSeries, newWindow, type AnnotationTool, type WindowSpec } from '@/core/model/spec';
import type { DatasetMeta, Interval } from '@/core/model/types';
import type { DrawnPoint, KlcEngine } from '@/render/klc/KlcEngine';
import { contentOf, useWorkspace, windowSpec } from '@/state/workspace';
import { patchWindow, useWindows } from '@/state/windows';
import { useDrawing } from '@/state/drawing';
import { usePrefs } from '@/state/prefs';
import { useDatasets } from '@/state/datasets';
import { useMessages } from '@/state/messages';
import { setEngine } from '@/features/workspace/engineRef';
import { chooseTool, confirmText, deleteAll, deleteSelected, editText, setStyle, toggleHideAll, toggleLockAll } from '@/features/drawing/actions';
import { addCompare, moveCompare, removeCompare } from '@/features/compare/actions';
import { splitWindow } from '@/features/workspace/windowActions';

/** Stands in for a window's chart engine: records the armed tool and can finish a drawing. */
class FakeEngine {
  armed: { tool: AnnotationTool; done: (paneId: string, points: DrawnPoint[]) => void } | null = null;
  cancelled = 0;
  startDrawing(tool: AnnotationTool, _style: unknown, _magnet: boolean, done: (paneId: string, points: DrawnPoint[]) => void) {
    this.armed = { tool, done };
  }
  cancelDrawing() {
    if (this.armed) this.cancelled++;
    this.armed = null;
  }
  clearMeasure() {}
  /** The user finishes the drawing in this chart. */
  draw(paneId: string, points: DrawnPoint[]) {
    const a = this.armed!;
    this.armed = null;
    a.done(paneId, points);
  }
}

const P1 = [{ time: 1, value: 100 }];
const P2 = [
  { time: 1, value: 100 },
  { time: 5, value: 120 },
];

let engines: Record<string, FakeEngine> = {};

function reset(...windows: WindowSpec[]) {
  for (const id of Object.keys(engines)) setEngine(id, null);
  const [first] = windows;
  useWorkspace.getState().open({ id: 'ws', name: 'WS', createdAt: 0, saved: true }, contentOf(first));
  if (windows.length > 1) useWorkspace.getState().update((d) => void d.windows.push(...windows.slice(1)));
  useWindows.setState({ activeId: first.id, byId: {}, maximised: null });
  useDrawing.setState({ tool: null, selected: null, textEdit: null });
  usePrefs.setState({ drawStyles: {}, magnet: true });
  useMessages.setState({ messages: [] });
  engines = {};
  for (const w of useWorkspace.getState().content.windows) {
    engines[w.id] = new FakeEngine();
    setEngine(w.id, engines[w.id] as unknown as KlcEngine);
  }
}

const annotations = (id = 'a') => windowSpec(id)!.annotations;

describe('drawing tools (design/09 §8)', () => {
  beforeEach(() => reset(newWindow({ id: 'a' }), newWindow({ id: 'b' })));

  it('arm every window; the one drawn in keeps the drawing and the others are disarmed', () => {
    chooseTool('segment');
    expect(engines.a.armed?.tool).toBe('segment');
    expect(engines.b.armed?.tool).toBe('segment');
    engines.b.draw(windowSpec('b')!.panes[0].id, P2);
    expect(annotations('b')).toEqual([expect.objectContaining({ tool: 'segment', points: P2, style: DEFAULT_ANNOTATION_STYLE, locked: false })]);
    expect(annotations('a')).toEqual([]);
    expect(engines.a.armed).toBeNull();
    expect(useDrawing.getState().tool).toBeNull();
    expect(useWindows.getState().activeId).toBe('b');
  });

  it('disarm everything with no tool', () => {
    chooseTool('ray');
    chooseTool(null);
    expect(engines.a.armed).toBeNull();
    expect(engines.b.armed).toBeNull();
    expect(useDrawing.getState().tool).toBeNull();
  });

  it('use the last style picked for the tool', () => {
    const style = { color: 'accent.3', width: 2 as const, dash: 'dot' as const };
    setStyle('hline', style);
    expect(usePrefs.getState().drawStyles.hline).toEqual(style);
    chooseTool('hline');
    engines.a.draw(windowSpec('a')!.panes[0].id, P1);
    expect(annotations()[0].style).toEqual(style);
  });

  it('ask for the text of a text or note first; empty text adds nothing', () => {
    const pane = windowSpec('a')!.panes[0].id;
    chooseTool('note');
    engines.a.draw(pane, P1);
    expect(annotations()).toEqual([]);
    expect(useDrawing.getState().textEdit?.pending).toMatchObject({ tool: 'note', paneId: pane });
    confirmText('   ');
    expect(annotations()).toEqual([]);
    chooseTool('text');
    engines.a.draw(pane, P1);
    confirmText('  Support  ');
    expect(annotations()).toEqual([expect.objectContaining({ tool: 'text', text: 'Support' })]);
  });

  it('edit text, and remove a text whose text is cleared', () => {
    chooseTool('text');
    engines.a.draw(windowSpec('a')!.panes[0].id, P1);
    confirmText('One');
    const id = annotations()[0].id;
    editText('a', id);
    expect(useDrawing.getState().textEdit).toMatchObject({ windowId: 'a', id, initial: 'One' });
    confirmText('Two');
    expect(annotations()[0].text).toBe('Two');
    editText('a', id);
    confirmText('');
    expect(annotations()).toEqual([]);
  });

  it('delete the selected drawing, or all of a window’s; both undo', () => {
    const pane = windowSpec('a')!.panes[0].id;
    for (const t of ['segment', 'hline'] as const) {
      chooseTool(t);
      engines.a.draw(pane, P2);
    }
    expect(deleteSelected()).toBe(false);
    useDrawing.getState().set({ selected: { windowId: 'a', id: annotations()[0].id } });
    expect(deleteSelected()).toBe(true);
    expect(annotations().map((a) => a.tool)).toEqual(['hline']);
    expect(useDrawing.getState().selected).toBeNull();
    useWorkspace.getState().undo();
    expect(annotations()).toHaveLength(2);
    deleteAll('a');
    expect(annotations()).toEqual([]);
  });

  it('lock all, unlock all, hide all, and restyle the selected drawing', () => {
    const pane = windowSpec('a')!.panes[0].id;
    chooseTool('segment');
    engines.a.draw(pane, P2);
    toggleLockAll('a');
    expect(annotations()[0].locked).toBe(true);
    toggleLockAll('a');
    expect(annotations()[0].locked).toBe(false);
    toggleHideAll('a');
    expect(useWindows.getState().byId.a.drawingsHidden).toBe(true);
    useDrawing.getState().set({ selected: { windowId: 'a', id: annotations()[0].id } });
    setStyle(null, { color: 'down', width: 3, dash: 'dash' });
    expect(annotations()[0].style).toEqual({ color: 'down', width: 3, dash: 'dash' });
    expect(usePrefs.getState().drawStyles.segment).toEqual({ color: 'down', width: 3, dash: 'dash' });
  });
});

function meta(id: string, symbol: string, base: Interval): DatasetMeta {
  return { id, symbol, baseInterval: base, origin: { kind: 'file', name: `${symbol}.csv`, size: 1 } } as unknown as DatasetMeta;
}

const daily: Interval = { unit: 'day', count: 1 };
const lastMessage = () => useMessages.getState().messages.at(-1);

describe('compare actions (design/09 §5)', () => {
  beforeEach(() => {
    reset(newWindow({ id: 'a', price: newPriceSeries({ data: { kind: 'local', datasetId: 'spx', label: 'spx.csv' }, datasetId: 'spx' }) }));
    useDatasets.setState({ metas: { spx: meta('spx', 'SPX', daily) } });
  });

  it('add a loaded dataset as a line in the first pane', () => {
    addCompare(meta('gold', 'GOLD', daily));
    const [s] = compareSeriesOf(windowSpec('a')!);
    expect(s).toMatchObject({ datasetId: 'gold', display: 'line', data: { kind: 'local', datasetId: 'gold', label: 'GOLD.csv' } });
    expect(useDatasets.getState().metas.gold).toBeDefined();
  });

  it('refuse a chart without data, a duplicate, and data that can’t share the time axis', () => {
    addCompare(meta('spx', 'SPX', daily));
    expect(lastMessage()).toMatchObject({ kind: 'info', text: expect.stringMatching(/already in this chart/) });
    addCompare(meta('odd', 'ODD', { unit: 'minute', count: 7 }));
    expect(lastMessage()).toMatchObject({ kind: 'error', text: expect.stringMatching(/can't share a time axis/) });
    useDatasets.setState({ metas: {} });
    addCompare(meta('gold', 'GOLD', daily));
    expect(lastMessage()).toMatchObject({ kind: 'error', text: expect.stringMatching(/Load data for the chart first/) });
    expect(compareSeriesOf(windowSpec('a')!)).toEqual([]);
  });

  it('refuse more than five and say so', () => {
    for (let i = 0; i < 5; i++) addCompare(meta(`c${i}`, `C${i}`, daily));
    addCompare(meta('c5', 'C5', daily));
    expect(compareSeriesOf(windowSpec('a')!)).toHaveLength(5);
    expect(lastMessage()).toMatchObject({ kind: 'error', text: expect.stringMatching(/up to 5/) });
  });

  it('say when coarser data raises the window interval', () => {
    patchWindow('a', { derivation: { datasetId: 'spx', kind: 'candle', interval: daily, alignment: 'calendar', priceSource: 'close', smoothing: { method: 'none' }, smoothInLogSpace: false } });
    addCompare(meta('w', 'WEEKLY', { unit: 'week', count: 1 }));
    expect(lastMessage()).toMatchObject({ kind: 'info', text: expect.stringMatching(/now shows weekly bars/) });
  });

  it('move a series to its own pane and back, and remove it', () => {
    addCompare(meta('gold', 'GOLD', daily));
    const id = compareSeriesOf(windowSpec('a')!)[0].id;
    moveCompare(id, 'new');
    expect(windowSpec('a')!.panes.at(-1)!.series[0].id).toBe(id);
    moveCompare(id, 'first');
    expect(windowSpec('a')!.panes[0].series.map((s) => s.id)).toContain(id);
    removeCompare(id);
    expect(compareSeriesOf(windowSpec('a')!)).toEqual([]);
  });

  it('act on the window given, not the active one', () => {
    splitWindow('row', 'a');
    const b = useWindows.getState().activeId;
    useWindows.setState({ activeId: 'a' });
    addCompare(meta('gold', 'GOLD', daily), b);
    expect(compareSeriesOf(windowSpec(b)!)).toHaveLength(1);
    expect(compareSeriesOf(windowSpec('a')!)).toHaveLength(0);
  });
});
