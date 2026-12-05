import { describe, expect, it } from 'vitest';
import {
  copyWindow,
  isLinked,
  linkedWith,
  presetLayout,
  removeFromLayout,
  setLinked,
  setSplitSizes,
  splitLayout,
  unlinkWindow,
  windowIds,
} from '@/core/model/layout';
import { addCompareSeries, anchorOf, newWindow, volumeOf, type LayoutNode } from '@/core/model/spec';

const W = (windowId: string): LayoutNode => ({ kind: 'window', windowId });

describe('splitting windows (design/09 §2.1)', () => {
  it('splits a single window in two, side by side or stacked', () => {
    expect(splitLayout(W('a'), 'a', 'b', 'row')).toEqual({ kind: 'split', dir: 'row', sizes: [0.5, 0.5], children: [W('a'), W('b')] });
    expect(splitLayout(W('a'), 'a', 'b', 'column')).toMatchObject({ dir: 'column', children: [W('a'), W('b')] });
  });

  it('joins a split in the same direction instead of nesting', () => {
    const two = splitLayout(W('a'), 'a', 'b', 'row');
    const three = splitLayout(two, 'b', 'c', 'row');
    expect(three).toEqual({ kind: 'split', dir: 'row', sizes: [0.5, 0.25, 0.25], children: [W('a'), W('b'), W('c')] });
    expect(windowIds(three)).toEqual(['a', 'b', 'c']);
  });

  it('nests a split in the other direction', () => {
    const t = splitLayout(splitLayout(W('a'), 'a', 'b', 'row'), 'b', 'c', 'column');
    expect(t).toEqual({
      kind: 'split',
      dir: 'row',
      sizes: [0.5, 0.5],
      children: [W('a'), { kind: 'split', dir: 'column', sizes: [0.5, 0.5], children: [W('b'), W('c')] }],
    });
  });

  it('gives a closed window’s space to its siblings and collapses single-child splits', () => {
    const t = splitLayout(splitLayout(W('a'), 'a', 'b', 'row'), 'b', 'c', 'column');
    expect(removeFromLayout(t, 'c')).toEqual({ kind: 'split', dir: 'row', sizes: [0.5, 0.5], children: [W('a'), W('b')] });
    expect(removeFromLayout(removeFromLayout(t, 'c')!, 'a')).toEqual(W('b'));
    const three = { kind: 'split' as const, dir: 'row' as const, sizes: [0.5, 0.25, 0.25], children: [W('a'), W('b'), W('c')] };
    expect(removeFromLayout(three, 'a')).toMatchObject({ sizes: [0.5, 0.5] });
    expect(removeFromLayout(W('a'), 'a')).toBeNull();
  });

  it('sets sizes of a nested split, normalised, ignoring bad input', () => {
    const t = splitLayout(splitLayout(W('a'), 'a', 'b', 'row'), 'b', 'c', 'column');
    const s = setSplitSizes(t, [1], [3, 1]);
    expect(s).toMatchObject({ children: [W('a'), { sizes: [0.75, 0.25] }] });
    expect(setSplitSizes(t, [], [1, 0])).toBe(t);
    expect(setSplitSizes(t, [7], [1, 1])).toEqual(t);
  });

  it('builds preset arrangements', () => {
    expect(windowIds(presetLayout('grid', ['a', 'b', 'c', 'd']))).toEqual(['a', 'b', 'c', 'd']);
    expect(presetLayout('column', ['a', 'b'])).toMatchObject({ dir: 'column', children: [W('a'), W('b')] });
    expect(presetLayout('single', ['a'])).toEqual(W('a'));
  });
});

describe('copying a window', () => {
  it('gets new ids everywhere, keeps settings, and volume follows the copied series', () => {
    const w = newWindow({ patch: { timeFrame: { preset: '5Y' }, interval: { unit: 'week', count: 1 } } });
    addCompareSeries(w, { kind: 'sample', sample: 'us500' }, 'ds');
    const c = copyWindow(w);
    expect(c.id).not.toBe(w.id);
    expect(c.panes.map((p) => p.id)).not.toEqual(w.panes.map((p) => p.id));
    const ids = (x: typeof w) => x.panes.flatMap((p) => p.series.map((s) => s.id));
    expect(ids(c).some((id) => ids(w).includes(id))).toBe(false);
    expect(volumeOf(c, anchorOf(c)!.id)).not.toBeNull();
    expect(c).toMatchObject({ timeFrame: { preset: '5Y' }, interval: { unit: 'week', count: 1 } });
    expect(c.panes[0].series[1]).toMatchObject({ datasetId: 'ds', display: 'line' });
    c.panes[0].series.pop();
    expect(w.panes[0].series).toHaveLength(2); // no shared objects
  });
});

describe('link groups (design/09 §2.3)', () => {
  it('link and unlink windows by kind', () => {
    let links = setLinked([], 'crosshair', ['a', 'b'], true);
    expect(isLinked(links, 'crosshair', 'a')).toBe(true);
    expect(isLinked(links, 'timeRange', 'a')).toBe(false);
    expect(linkedWith(links, 'crosshair', 'a')).toEqual(['b']);
    links = setLinked(links, 'crosshair', ['c'], true);
    expect(linkedWith(links, 'crosshair', 'c')).toEqual(['a', 'b']);
    links = setLinked(links, 'timeRange', ['a', 'c'], true);
    expect(linkedWith(links, 'timeRange', 'a')).toEqual(['c']);
    expect(linkedWith(links, 'crosshair', 'a')).toEqual(['b', 'c']);
  });

  it('drop a group that has fewer than two windows left', () => {
    let links = setLinked([], 'crosshair', ['a', 'b'], true);
    links = setLinked(links, 'crosshair', ['b'], false);
    expect(links).toEqual([]);
    links = unlinkWindow(setLinked([], 'crosshair', ['a', 'b', 'c'], true), 'a');
    expect(linkedWith(links, 'crosshair', 'b')).toEqual(['c']);
    expect(unlinkWindow(links, 'b')).toEqual([]);
  });
});
