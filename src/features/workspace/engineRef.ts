import type { KlcEngine } from '@/render/klc/KlcEngine';
import { activeWindowId, patchWindow, windowState } from '@/state/windows';

// The chart engine of each window, for toolbar actions (measure, export, keyboard).
const engines = new Map<string, KlcEngine>();
if (process.env.NODE_ENV !== 'production') (globalThis as unknown as { __fxEngines?: Map<string, KlcEngine> }).__fxEngines = engines;

export function setEngine(windowId: string, e: KlcEngine | null): void {
  if (e) engines.set(windowId, e);
  else engines.delete(windowId);
}

/** The engine of a window; the active window's by default. */
export function getEngine(windowId: string = activeWindowId()): KlcEngine | null {
  return engines.get(windowId) ?? null;
}

/** Every window's engine, by window id. */
export function allEngines(): [string, KlcEngine][] {
  return [...engines];
}

/** Start or clear the measure tool in a window (the active one by default). */
export function toggleMeasure(windowId: string = activeWindowId()): void {
  const e = getEngine(windowId);
  if (!e) return;
  const measuring = windowState(windowId).measuring;
  if (measuring) e.clearMeasure();
  else e.startMeasure();
  patchWindow(windowId, { measuring: !measuring });
}

/** Clear the measure tool if it is on; returns whether it was. */
export function cancelMeasure(windowId: string = activeWindowId()): boolean {
  if (!windowState(windowId).measuring) return false;
  getEngine(windowId)?.clearMeasure();
  patchWindow(windowId, { measuring: false });
  return true;
}
