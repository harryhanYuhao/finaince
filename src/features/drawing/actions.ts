'use client';

// Drawing tools (design/09 §8): arm a tool, save what was drawn, edit, lock, hide and delete.
// Edits to drawings are undo steps; the armed tool, selection and hiding are not.

import {
  DEFAULT_ANNOTATION_STYLE,
  addAnnotation,
  isTextTool,
  removeAnnotation,
  updateAnnotation,
  type AnnotationStyle,
  type AnnotationTool,
  type WindowSpec,
} from '@/core/model/spec';
import type { DrawnPoint } from '@/render/klc/KlcEngine';
import { useDrawing } from '@/state/drawing';
import { usePrefs } from '@/state/prefs';
import { activeWindowId, patchWindow, useWindows, windowState } from '@/state/windows';
import { updateWindow, windowSpec } from '@/state/workspace';
import { allEngines, cancelMeasure } from '../workspace/engineRef';

export function styleFor(tool: AnnotationTool): AnnotationStyle {
  return usePrefs.getState().drawStyles[tool] ?? DEFAULT_ANNOTATION_STYLE;
}

/**
 * Arm a tool in every window: the first click decides which window and pane it is drawn in
 * (design/09 §8.1). One drawing per pick; null puts the cursor back.
 */
export function chooseTool(tool: AnnotationTool | null): void {
  for (const [, e] of allEngines()) e.cancelDrawing();
  useDrawing.getState().set({ tool });
  if (!tool) return;
  cancelMeasure();
  const style = styleFor(tool);
  const magnet = usePrefs.getState().magnet;
  for (const [windowId, e] of allEngines()) e.startDrawing(tool, style, magnet, (paneId, points) => finish(windowId, tool, paneId, points, style));
}

function finish(windowId: string, tool: AnnotationTool, paneId: string, points: DrawnPoint[], style: AnnotationStyle): void {
  for (const [id, e] of allEngines()) if (id !== windowId) e.cancelDrawing();
  useDrawing.getState().set({ tool: null });
  useWindows.getState().setActive(windowId);
  if (isTextTool(tool)) {
    useDrawing.getState().set({ textEdit: { windowId, pending: { tool, paneId, points, style }, initial: '' } });
    return;
  }
  updateWindow((w) => void addAnnotation(w as WindowSpec, { tool, paneId, points, style, locked: false }), { windowId });
}

/** Save the text of a new or edited text/note; empty text removes it. */
export function confirmText(text: string): void {
  const edit = useDrawing.getState().textEdit;
  useDrawing.getState().set({ textEdit: null });
  if (!edit) return;
  const t = text.trim().slice(0, 500);
  const { windowId, pending, id } = edit;
  if (pending) {
    if (t) updateWindow((w) => void addAnnotation(w as WindowSpec, { ...pending, text: t, locked: false }), { windowId });
  } else if (id) {
    updateWindow((w) => void (t ? updateAnnotation(w as WindowSpec, id, { text: t }) : removeAnnotation(w as WindowSpec, id)), { windowId });
  }
}

export function editText(windowId: string, id: string): void {
  const a = windowSpec(windowId)?.annotations.find((x) => x.id === id);
  if (a && isTextTool(a.tool)) useDrawing.getState().set({ textEdit: { windowId, id, initial: a.text ?? '' } });
}

export function moveAnnotation(windowId: string, id: string, points: DrawnPoint[]): void {
  updateWindow((w) => void updateAnnotation(w as WindowSpec, id, { points }), { windowId });
}

/** Delete the selected drawing; returns whether there was one. */
export function deleteSelected(): boolean {
  const sel = useDrawing.getState().selected;
  if (!sel) return false;
  useDrawing.getState().set({ selected: null });
  updateWindow((w) => void removeAnnotation(w as WindowSpec, sel.id), { windowId: sel.windowId });
  return true;
}

export function deleteAll(windowId: string = activeWindowId()): void {
  useDrawing.getState().set({ selected: null });
  updateWindow((w) => void (w.annotations = []), { windowId });
}

/** Lock every drawing in a window, or unlock them all if they are all locked. */
export function toggleLockAll(windowId: string = activeWindowId()): void {
  updateWindow((w) => {
    const lock = !w.annotations.every((a) => a.locked);
    for (const a of w.annotations) a.locked = lock;
  }, { windowId });
}

export function toggleHideAll(windowId: string = activeWindowId()): void {
  patchWindow(windowId, { drawingsHidden: !windowState(windowId).drawingsHidden });
}

/** Style for a tool from now on, and for the selected drawing if there is one. */
export function setStyle(tool: AnnotationTool | null, style: AnnotationStyle): void {
  const sel = useDrawing.getState().selected;
  const a = sel ? windowSpec(sel.windowId)?.annotations.find((x) => x.id === sel.id) : undefined;
  const t = tool ?? a?.tool;
  if (t) usePrefs.getState().setDrawStyle(t, style);
  if (sel && a) updateWindow((w) => void updateAnnotation(w as WindowSpec, sel.id, { style }), { windowId: sel.windowId, group: 'draw-style' });
  // A tool already armed draws in the new style.
  if (tool && useDrawing.getState().tool === tool) chooseTool(tool);
}
