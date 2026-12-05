// Drawing tool state (design/09 §8): the armed tool, the selected drawing and the text being
// edited. Not saved; the drawings themselves are in each window's spec.

import { create } from 'zustand';
import type { AnnotationStyle, AnnotationTool } from '@/core/model/spec';
import type { DrawnPoint } from '@/render/klc/KlcEngine';

export interface TextEdit {
  windowId: string;
  /** An existing drawing whose text is edited… */
  id?: string;
  /** …or a new text or note waiting for its text. */
  pending?: { tool: AnnotationTool; paneId: string; points: DrawnPoint[]; style: AnnotationStyle };
  initial: string;
}

interface DrawingState {
  tool: AnnotationTool | null;
  selected: { windowId: string; id: string } | null;
  textEdit: TextEdit | null;
  set: (patch: Partial<Omit<DrawingState, 'set'>>) => void;
}

export const useDrawing = create<DrawingState>()((set) => ({
  tool: null,
  selected: null,
  textEdit: null,
  set: (patch) => set(patch),
}));
