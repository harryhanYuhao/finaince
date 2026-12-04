// Per-window chart state (design/09 §10): what each chart window shows right now. Not saved and
// not part of undo. Components read their window through `WindowContext` (features/workspace/window).

import { create } from 'zustand';
import type { RangeStats } from '@/core/stats/rangeStats';
import type { TimeRange } from '@/core/model/types';
import type { DerivationSpec } from '@/core/model/spec';
import { Emitter, type HoverBar } from '@/render/events';

export interface WindowRuntime {
  visibleRange: TimeRange | null;
  stats: RangeStats | null;
  /** The selected time frame has more bars than fit on screen (design/04 §1.1). */
  overflow: { shown: number; total: number } | null;
  loading: boolean;
  /** Bumped when the user re-selects the current time frame, so the chart re-fits it. */
  rangeNonce: number;
  measuring: boolean;
  /** Effective derivation of the chart (resolved interval/step), published by ChartHost. */
  derivation: DerivationSpec | null;
  lastBar: HoverBar | null;
}

export const EMPTY_WINDOW: WindowRuntime = {
  visibleRange: null,
  stats: null,
  overflow: null,
  loading: false,
  rangeNonce: 0,
  measuring: false,
  derivation: null,
  lastBar: null,
};

/** Window id used before a workspace is open. */
export const DEFAULT_WINDOW_ID = 'main';

interface WindowsState {
  /** The window that workspace-wide controls (settings, shortcuts, export, headline) act on. */
  activeId: string;
  byId: Record<string, WindowRuntime>;
  setActive: (id: string) => void;
  patch: (id: string, patch: Partial<WindowRuntime>) => void;
  /** Forget a window's state, e.g. when another workspace opens. */
  remove: (id: string) => void;
}

export const useWindows = create<WindowsState>()((set) => ({
  activeId: DEFAULT_WINDOW_ID,
  byId: {},
  setActive: (id) => set({ activeId: id }),
  patch: (id, patch) => set((s) => ({ byId: { ...s.byId, [id]: { ...(s.byId[id] ?? EMPTY_WINDOW), ...patch } } })),
  remove: (id) =>
    set((s) => {
      if (!(id in s.byId)) return s;
      const byId = { ...s.byId };
      delete byId[id];
      return { byId };
    }),
}));

export function windowState(id: string): WindowRuntime {
  return useWindows.getState().byId[id] ?? EMPTY_WINDOW;
}

export function activeWindowId(): string {
  return useWindows.getState().activeId;
}

export function patchWindow(id: string, patch: Partial<WindowRuntime>): void {
  useWindows.getState().patch(id, patch);
}

// Crosshair values change on every mouse move, so they stay out of the store: one emitter per window.
const hoverBuses = new Map<string, Emitter<HoverBar | null>>();

export function hoverBus(id: string): Emitter<HoverBar | null> {
  let bus = hoverBuses.get(id);
  if (!bus) {
    bus = new Emitter<HoverBar | null>(null);
    hoverBuses.set(id, bus);
  }
  return bus;
}

export function dropHoverBus(id: string): void {
  hoverBuses.delete(id);
}
