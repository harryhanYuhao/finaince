import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ANNOTATION_STYLE,
  addAnnotation,
  addCompareSeries,
  anchorOf,
  moveSeries,
  newWindow,
  removeAnnotation,
  removeSeries,
  setVolume,
  updateAnnotation,
} from '@/core/model/spec';
import { copyWindow } from '@/core/model/layout';
import { normaliseWindow } from '@/core/model/workspace';

const line = (paneId: string, tool: 'segment' | 'vline' = 'segment') => ({
  tool,
  paneId,
  points: [
    { time: 1, value: 100 },
    { time: 2, value: 110 },
  ],
  style: DEFAULT_ANNOTATION_STYLE,
  locked: false,
});

describe('drawings (design/09 §8.2)', () => {
  it('are anchored to the first price series of their pane; vertical lines to none', () => {
    const w = newWindow();
    const a = addAnnotation(w, line(w.panes[0].id))!;
    expect(a.seriesId).toBe(anchorOf(w)!.id);
    expect(addAnnotation(w, line(w.panes[0].id, 'vline'))!.seriesId).toBeNull();
    expect(addAnnotation(w, line(w.panes[1].id))!.seriesId).toBeNull(); // the volume pane has no price series
    expect(addAnnotation(w, line('nope'))).toBeNull();
    expect(w.annotations).toHaveLength(3);
  });

  it('are edited and removed by id', () => {
    const w = newWindow();
    const a = addAnnotation(w, { ...line(w.panes[0].id), tool: 'text', text: 'hi' } as never)!;
    expect(updateAnnotation(w, a.id, { text: 'Support', locked: true })).toBe(true);
    expect(w.annotations[0]).toMatchObject({ text: 'Support', locked: true });
    expect(updateAnnotation(w, 'x', { locked: true })).toBe(false);
    expect(removeAnnotation(w, a.id)).toBe(true);
    expect(removeAnnotation(w, a.id)).toBe(false);
  });

  it('follow their series to another pane and go with it when it is removed', () => {
    const w = newWindow();
    const s = addCompareSeries(w, null, 'ds')!;
    // A drawing on the compare series: the price pane, but anchored to it explicitly.
    const a = addAnnotation(w, line(w.panes[0].id))!;
    a.seriesId = s.id;
    const onAnchor = addAnnotation(w, line(w.panes[0].id))!;
    moveSeries(w, s.id, 'new');
    expect(a.paneId).toBe(w.panes[2].id);
    expect(onAnchor.paneId).toBe(w.panes[0].id);
    removeSeries(w, s.id);
    expect(w.annotations.map((x) => x.id)).toEqual([onAnchor.id]);
  });

  it('go with their pane when the pane goes', () => {
    const w = newWindow();
    addAnnotation(w, line(w.panes[1].id)); // in the volume pane
    setVolume(w, anchorOf(w)!.id, 'off');
    expect(w.annotations).toEqual([]);
  });

  it('are copied with a window and dropped on load when their pane is unknown', () => {
    const w = newWindow();
    const a = addAnnotation(w, line(w.panes[0].id))!;
    const c = copyWindow(w);
    expect(c.annotations[0]).toMatchObject({ paneId: c.panes[0].id, seriesId: anchorOf(c)!.id, points: a.points });
    expect(c.annotations[0].id).not.toBe(a.id);
    const raw = JSON.parse(JSON.stringify({ ...w, annotations: [...w.annotations, { ...a, id: 'b', paneId: 'gone' }] }));
    expect(normaliseWindow(raw).annotations.map((x) => x.id)).toEqual([a.id]);
  });
});
