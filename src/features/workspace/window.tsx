'use client';

// Which chart window a component belongs to (design/09 §10). Components inside a window get its id
// from the provider; workspace-wide components (headline, stats strip, toolbar) use the active window.

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { EMPTY_WINDOW, hoverBus, useWindows, type WindowRuntime } from '@/state/windows';
import type { HoverBar } from '@/render/events';
import { useWorkspace } from '@/state/workspace';
import { chartView, type ChartView, type WindowSpec } from '@/core/model/spec';

const WindowContext = createContext<string | null>(null);

export function WindowProvider({ id, children }: { id: string; children: ReactNode }) {
  return <WindowContext.Provider value={id}>{children}</WindowContext.Provider>;
}

export function useWindowId(): string {
  const own = useContext(WindowContext);
  const active = useWindows((s) => s.activeId);
  return own ?? active;
}

export function useWindowUi<T>(select: (w: WindowRuntime) => T): T {
  const id = useWindowId();
  return useWindows((s) => select(s.byId[id] ?? EMPTY_WINDOW));
}

/** The bar under the crosshair in this window, or null. */
export function useWindowHover(): HoverBar | null {
  const id = useWindowId();
  const subscribe = useCallback((cb: () => void) => hoverBus(id).subscribe(cb), [id]);
  return useSyncExternalStore(subscribe, () => hoverBus(id).get(), () => null);
}

/** This window's saved settings. */
export function useWindowSpec(): WindowSpec | null {
  const id = useWindowId();
  return useWorkspace((s) => s.content.windows.find((w) => w.id === id) ?? null);
}

/** This window seen as one main series (design/09 §9 `ChartView`). */
export function useChartView(): ChartView | null {
  const w = useWindowSpec();
  return useMemo(() => (w ? chartView(w) : null), [w]);
}
