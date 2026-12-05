// Window layout of a workspace (design/09 §2): a split tree of windows, copies of windows, and
// link groups. Pure functions on plain objects (also usable on immer drafts).

import { newId, type LayoutNode, type LinkGroup, type PaneSpec, type WindowSpec } from './spec';

/** Windows per workspace for now (design/09 §2.1). */
export const MAX_WINDOWS = 4;

export type SplitDir = 'row' | 'column';

/** Window ids in reading order. */
export function windowIds(node: LayoutNode): string[] {
  return node.kind === 'window' ? [node.windowId] : node.children.flatMap(windowIds);
}

/**
 * Put `newWindowId` next to `targetId`: to its right (`row`) or below it (`column`). A split in
 * the same direction as the parent joins the parent, so three windows side by side stay one row
 * of equal thirds rather than a nested pair. The two windows share the target's space equally.
 */
export function splitLayout(root: LayoutNode, targetId: string, newWindowId: string, dir: SplitDir): LayoutNode {
  const leaf: LayoutNode = { kind: 'window', windowId: newWindowId };
  const walk = (node: LayoutNode): LayoutNode => {
    if (node.kind === 'window') {
      return node.windowId === targetId ? { kind: 'split', dir, sizes: [0.5, 0.5], children: [node, leaf] } : node;
    }
    const i = node.children.findIndex((c) => c.kind === 'window' && c.windowId === targetId);
    if (i >= 0 && node.dir === dir) {
      const half = node.sizes[i] / 2;
      return {
        ...node,
        sizes: [...node.sizes.slice(0, i), half, half, ...node.sizes.slice(i + 1)],
        children: [...node.children.slice(0, i + 1), leaf, ...node.children.slice(i + 1)],
      };
    }
    return { ...node, children: node.children.map(walk) };
  };
  return walk(root);
}

/** Remove a window; its space goes to its siblings and a split left with one child disappears. */
export function removeFromLayout(root: LayoutNode, windowId: string): LayoutNode | null {
  if (root.kind === 'window') return root.windowId === windowId ? null : root;
  const kept: { node: LayoutNode; size: number }[] = [];
  root.children.forEach((c, i) => {
    const n = removeFromLayout(c, windowId);
    if (n) kept.push({ node: n, size: root.sizes[i] });
  });
  if (kept.length === 0) return null;
  if (kept.length === 1) return kept[0].node;
  const total = kept.reduce((a, k) => a + k.size, 0);
  return { ...root, sizes: kept.map((k) => k.size / total), children: kept.map((k) => k.node) };
}

/** Set the sizes of the split at `path` (child indices from the root); they are normalised. */
export function setSplitSizes(root: LayoutNode, path: number[], sizes: number[]): LayoutNode {
  if (root.kind === 'window') return root;
  if (path.length === 0) {
    if (sizes.length !== root.children.length || sizes.some((s) => !(s > 0))) return root;
    const total = sizes.reduce((a, b) => a + b, 0);
    return { ...root, sizes: sizes.map((s) => s / total) };
  }
  const [i, ...rest] = path;
  if (!root.children[i]) return root;
  return { ...root, children: root.children.map((c, j) => (j === i ? setSplitSizes(c, rest, sizes) : c)) };
}

/** A preset arrangement of up to four windows, in reading order (design/09 §2.1). */
export type LayoutPreset = 'single' | 'row' | 'column' | 'grid';

export const PRESET_SLOTS: Record<LayoutPreset, number> = { single: 1, row: 2, column: 2, grid: 4 };

export function presetLayout(preset: LayoutPreset, ids: string[]): LayoutNode {
  const leaf = (i: number): LayoutNode => ({ kind: 'window', windowId: ids[i] });
  switch (preset) {
    case 'single':
      return leaf(0);
    case 'row':
    case 'column':
      return { kind: 'split', dir: preset, sizes: [0.5, 0.5], children: [leaf(0), leaf(1)] };
    case 'grid':
      return {
        kind: 'split',
        dir: 'column',
        sizes: [0.5, 0.5],
        children: [
          { kind: 'split', dir: 'row', sizes: [0.5, 0.5], children: [leaf(0), leaf(1)] },
          { kind: 'split', dir: 'row', sizes: [0.5, 0.5], children: [leaf(2), leaf(3)] },
        ],
      };
  }
}

/** A copy of a window under new ids; volume keeps following the copied price series. */
export function copyWindow(w: WindowSpec): WindowSpec {
  const ids = new Map<string, string>();
  for (const p of w.panes) for (const s of p.series) ids.set(s.id, newId('s'));
  const panes: PaneSpec[] = w.panes.map((p) => ({
    ...p,
    id: newId('p'),
    series: p.series.map((s) => (s.kind === 'volume' ? { ...s, id: ids.get(s.id)!, follows: ids.get(s.follows) ?? s.follows } : { ...s, id: ids.get(s.id)! })),
  }));
  const paneIds = new Map(w.panes.map((p, i) => [p.id, panes[i].id]));
  return {
    ...structuredClone(w),
    id: newId('win'),
    panes,
    annotations: w.annotations.map((a) => ({
      ...structuredClone(a),
      id: newId('a'),
      paneId: paneIds.get(a.paneId) ?? a.paneId,
      seriesId: a.seriesId ? (ids.get(a.seriesId) ?? a.seriesId) : null,
    })),
  };
}

// ------------------------------------------------------------------------------------ links

export type LinkKind = 'crosshair' | 'timeRange';

/** The single group per kind used for now (design/09 §2.3); several coloured groups can come later. */
const GROUP: Record<LinkKind, { id: string; color: string }> = {
  crosshair: { id: 'link-crosshair', color: 'accent.2' },
  timeRange: { id: 'link-time', color: 'accent.4' },
};

function groupOf(links: LinkGroup[], kind: LinkKind): LinkGroup | undefined {
  return links.find((g) => g.id === GROUP[kind].id);
}

export function isLinked(links: LinkGroup[], kind: LinkKind, windowId: string): boolean {
  return groupOf(links, kind)?.windowIds.includes(windowId) ?? false;
}

/** Windows that follow `windowId` for this kind of link (not including itself). */
export function linkedWith(links: LinkGroup[], kind: LinkKind, windowId: string): string[] {
  const g = links.find((x) => x[kind] && x.windowIds.includes(windowId));
  return g ? g.windowIds.filter((id) => id !== windowId) : [];
}

/** Add or remove windows from a kind's group. A group with fewer than two windows is dropped. */
export function setLinked(links: LinkGroup[], kind: LinkKind, windowIdsToSet: string[], on: boolean): LinkGroup[] {
  const g = groupOf(links, kind);
  const members = new Set(g?.windowIds ?? []);
  for (const id of windowIdsToSet) {
    if (on) members.add(id);
    else members.delete(id);
  }
  const others = links.filter((x) => x.id !== GROUP[kind].id);
  if (members.size < 2) return others;
  return [
    ...others,
    { id: GROUP[kind].id, color: GROUP[kind].color, crosshair: kind === 'crosshair', timeRange: kind === 'timeRange', windowIds: [...members] },
  ];
}

/** Drop a window from every group. */
export function unlinkWindow(links: LinkGroup[], windowId: string): LinkGroup[] {
  return links.flatMap((g) => {
    const ids = g.windowIds.filter((id) => id !== windowId);
    return ids.length >= 2 ? [{ ...g, windowIds: ids }] : [];
  });
}

export { GROUP as LINK_GROUPS };
