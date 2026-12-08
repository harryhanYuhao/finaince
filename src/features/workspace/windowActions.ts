'use client';

// Splitting, closing, arranging and linking chart windows (design/09 §2). Every change but
// maximising is an undo step.

import {
  MAX_WINDOWS,
  PRESET_SLOTS,
  copyWindow,
  isLinked,
  presetLayout,
  removeFromLayout,
  setLinked,
  setSplitSizes,
  splitLayout,
  unlinkWindow,
  windowIds,
  type LayoutPreset,
  type LinkKind,
  type SplitDir,
} from '@/core/model/layout';
import { activeWindowId, dropHoverBus, useWindows, windowState } from '@/state/windows';
import { useWorkspace, windowSpec } from '@/state/workspace';

/** Smallest useful window (design/09 §2.1). */
export const MIN_WINDOW = { width: 320, height: 200 };

/** Whether a window can be split that way; `reason` says why not. */
export function canSplit(dir: SplitDir, windowId: string = activeWindowId()): { ok: boolean; reason?: string } {
  const count = useWorkspace.getState().content.windows.length;
  if (count >= MAX_WINDOWS) return { ok: false, reason: `Up to ${MAX_WINDOWS} windows for now` };
  const size = windowState(windowId).size;
  if (size && dir === 'row' && size.width / 2 < MIN_WINDOW.width) return { ok: false, reason: 'Too narrow to split side by side' };
  if (size && dir === 'column' && size.height / 2 < MIN_WINDOW.height) return { ok: false, reason: 'Too short to split one above the other' };
  return { ok: true };
}

/** Split a window: the new one copies it and follows its crosshair. The new one becomes active. */
export function splitWindow(dir: SplitDir, windowId: string = activeWindowId()): void {
  const src = windowSpec(windowId);
  if (!src || !canSplit(dir, windowId).ok) return;
  const copy = copyWindow(src);
  useWorkspace.getState().update((d) => {
    d.windows.push(copy);
    d.layout = splitLayout(d.layout, src.id, copy.id, dir);
    d.links = setLinked(d.links, 'crosshair', [src.id, copy.id], true);
  });
  useWindows.setState({ maximised: null, activeId: copy.id });
}

/** Close a window; its neighbours take its space. The last window can't be closed. */
export function closeWindow(windowId: string = activeWindowId()): void {
  const { content } = useWorkspace.getState();
  if (content.windows.length <= 1) return;
  const layout = removeFromLayout(content.layout, windowId);
  if (!layout) return;
  useWorkspace.getState().update((d) => {
    d.windows = d.windows.filter((w) => w.id !== windowId);
    d.layout = layout;
    d.links = unlinkWindow(d.links, windowId);
  });
  const win = useWindows.getState();
  if (win.activeId === windowId || win.maximised) useWindows.setState({ activeId: win.activeId === windowId ? windowIds(layout)[0] : win.activeId, maximised: null });
  win.remove(windowId);
  dropHoverBus(windowId);
}

/**
 * Arrange windows as a preset. Missing windows are copies of the active one; `single` keeps only
 * the active window. Presets with fewer slots than windows (other than `single`) do nothing.
 */
export function applyPreset(preset: LayoutPreset): void {
  const { content } = useWorkspace.getState();
  const active = activeWindowId();
  const ids = windowIds(content.layout);
  const slots = PRESET_SLOTS[preset];
  if (preset !== 'single' && ids.length > slots) return;
  const src = windowSpec(active);
  if (!src) return;
  if (preset === 'single') {
    if (ids.length === 1) return;
    // One undo step for the whole change.
    useWorkspace.getState().update((d) => {
      d.windows = d.windows.filter((w) => w.id === active);
      d.layout = { kind: 'window', windowId: active };
      d.links = [];
    });
    const win = useWindows.getState();
    for (const id of ids) {
      if (id === active) continue;
      win.remove(id);
      dropHoverBus(id);
    }
    useWindows.setState({ maximised: null });
    return;
  }
  const copies = Array.from({ length: slots - ids.length }, () => copyWindow(src));
  const order = [...ids, ...copies.map((c) => c.id)];
  useWorkspace.getState().update((d) => {
    d.windows.push(...copies);
    d.layout = presetLayout(preset, order);
    if (copies.length) d.links = setLinked(d.links, 'crosshair', [active, ...copies.map((c) => c.id)], true);
  });
  useWindows.setState({ maximised: null });
}

/** Drag a divider: sizes of the split at `path`. Drags coalesce into one undo step. */
export function setLayoutSizes(path: number[], sizes: number[]): void {
  useWorkspace.getState().update((d) => {
    d.layout = setSplitSizes(d.layout, path, sizes);
  }, 'layout-sizes');
}

export function toggleMaximise(windowId: string = activeWindowId()): void {
  const w = useWindows.getState();
  useWindows.setState({ maximised: w.maximised === windowId ? null : windowId, activeId: windowId });
}

/**
 * Link or unlink a window's crosshair or time range with the others. Linking the first window of
 * a kind links every window, since a link needs two.
 */
export function setWindowLinked(kind: LinkKind, on: boolean, windowId: string = activeWindowId()): void {
  useWorkspace.getState().update((d) => {
    const links = d.links;
    const anyLinked = d.windows.some((w) => isLinked(links, kind, w.id));
    const ids = on && !anyLinked ? d.windows.map((w) => w.id) : [windowId];
    d.links = setLinked(links, kind, ids, on);
  });
}
