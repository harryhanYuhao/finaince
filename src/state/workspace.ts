// Workspace store: the open workspace's windows with one undo history (design/02 §5, 09 §10).

import { create } from 'zustand';
import { produce, type Draft } from 'immer';
import { anchorOf, newWindow, type LayoutNode, type LinkGroup, type PriceSeries, type WindowSpec } from '@/core/model/spec';
import { sameData } from '@/core/model/workspace';
import { activeWindowId } from './windows';

const HISTORY_LIMIT = 100;
const COALESCE_MS = 700;

/** Identity of the open workspace (design/08 §1). `null` until one is opened or created. */
export interface OpenWorkspace {
  id: string;
  name: string;
  createdAt: number;
  /** False until it has been saved once; empty new workspaces are not saved. */
  saved: boolean;
}

/** What undo and redo step through: the layout and every window. */
export interface WorkspaceContent {
  layout: LayoutNode;
  windows: WindowSpec[];
  links: LinkGroup[];
}

export function contentOf(w: WindowSpec): WorkspaceContent {
  return { layout: { kind: 'window', windowId: w.id }, windows: [w], links: [] };
}

interface WorkspaceState {
  content: WorkspaceContent;
  past: WorkspaceContent[];
  future: WorkspaceContent[];
  lastGroup: { key: string; at: number } | null;
  current: OpenWorkspace | null;
  /** Apply a change. Changes with the same `group` within 700 ms form one undo step (slider drags). */
  update: (recipe: (draft: Draft<WorkspaceContent>) => void, group?: string) => void;
  /** Open a workspace: its content, a fresh undo history. */
  open: (current: OpenWorkspace, content: WorkspaceContent) => void;
  /** Bind a series to its loaded dataset without an undo step (the data reference is unchanged). */
  bind: (windowId: string, seriesId: string, datasetId: string | null) => void;
  /** A dataset left this device: every series bound to it, in every window and undo step, is unbound. */
  unbindDataset: (datasetId: string) => void;
  setCurrent: (patch: Partial<OpenWorkspace>) => void;
  undo: () => void;
  redo: () => void;
}

const EMPTY = contentOf(newWindow({ id: 'main' }));

function findSeries(c: WorkspaceContent, windowId: string, seriesId: string): PriceSeries | null {
  const w = c.windows.find((x) => x.id === windowId);
  for (const p of w?.panes ?? []) for (const s of p.series) if (s.kind === 'price' && s.id === seriesId) return s;
  return null;
}

export const useWorkspace = create<WorkspaceState>()((set, get) => ({
  content: EMPTY,
  past: [],
  future: [],
  lastGroup: null,
  current: null,
  update: (recipe, group) => {
    const { content, past, lastGroup } = get();
    const next = produce(content, recipe);
    if (next === content) return;
    const now = Date.now();
    const coalesce = group && lastGroup && lastGroup.key === group && now - lastGroup.at < COALESCE_MS;
    set({
      content: next,
      past: coalesce ? past : [...past.slice(-HISTORY_LIMIT + 1), content],
      future: [],
      lastGroup: group ? { key: group, at: now } : null,
    });
  },
  open: (current, content) => set({ current, content, past: [], future: [], lastGroup: null }),
  bind: (windowId, seriesId, datasetId) => {
    const { content, past, future } = get();
    const ref = findSeries(content, windowId, seriesId)?.data ?? null;
    // History entries with the same data reference share the binding; others keep their own.
    const rebind = (c: WorkspaceContent, always: boolean) =>
      produce(c, (d) => {
        const s = findSeries(d as WorkspaceContent, windowId, seriesId) as Draft<PriceSeries> | null;
        if (s && s.datasetId !== datasetId && (always || sameData(s.data, ref))) s.datasetId = datasetId;
      });
    set({ content: rebind(content, true), past: past.map((c) => rebind(c, false)), future: future.map((c) => rebind(c, false)) });
  },
  unbindDataset: (datasetId) => {
    const unbind = (c: WorkspaceContent) =>
      produce(c, (d) => {
        for (const w of d.windows) for (const p of w.panes) for (const s of p.series) if (s.kind === 'price' && s.datasetId === datasetId) s.datasetId = null;
      });
    const { content, past, future } = get();
    set({ content: unbind(content), past: past.map(unbind), future: future.map(unbind) });
  },
  setCurrent: (patch) => {
    const cur = get().current;
    if (cur) set({ current: { ...cur, ...patch } });
  },
  undo: () => {
    const { past, content, future } = get();
    if (!past.length) return;
    set({ content: past[past.length - 1], past: past.slice(0, -1), future: [content, ...future], lastGroup: null });
  },
  redo: () => {
    const { future, content, past } = get();
    if (!future.length) return;
    set({ content: future[0], past: [...past, content], future: future.slice(1), lastGroup: null });
  },
}));

// ------------------------------------------------------------------------- window helpers

export function windowSpec(id: string = activeWindowId(), content = useWorkspace.getState().content): WindowSpec | null {
  return content.windows.find((w) => w.id === id) ?? null;
}

/** Edit one window (the active one by default). */
export function updateWindow(recipe: (w: Draft<WindowSpec>) => void, opts: { windowId?: string; group?: string } = {}): void {
  const id = opts.windowId ?? activeWindowId();
  useWorkspace.getState().update((d) => {
    const w = d.windows.find((x) => x.id === id);
    if (w) recipe(w);
  }, opts.group);
}

/** Edit a window's anchor series (design/09 §5.2), together with the window if needed. */
export function updateAnchor(recipe: (s: Draft<PriceSeries>, w: Draft<WindowSpec>) => void, opts: { windowId?: string; group?: string } = {}): void {
  updateWindow((w) => {
    const s = anchorOf(w as WindowSpec) as Draft<PriceSeries> | null;
    if (s) recipe(s, w);
  }, opts);
}

/** The active window's anchor series. */
export function activeAnchor(): PriceSeries | null {
  const w = windowSpec();
  return w ? anchorOf(w) : null;
}

/** Bind the active window's anchor to a loaded dataset, without an undo step. */
export function bindAnchor(datasetId: string | null): void {
  const w = windowSpec();
  const s = w ? anchorOf(w) : null;
  if (w && s) useWorkspace.getState().bind(w.id, s.id, datasetId);
}

/** The pre-workspace localStorage key; read once and upgraded (design/08 §1.3). */
export const LEGACY_WORKSPACE_KEY = 'finaince.workspace';
