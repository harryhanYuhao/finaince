'use client';

import { useEffect } from 'react';
import { updateAnchor, useWorkspace, windowSpec } from '@/state/workspace';
import { anchorOf } from '@/core/model/spec';
import { useUi } from '@/state/ui';
import { useDatasets } from '@/state/datasets';
import { cancelMeasure, getEngine, toggleMeasure } from './engineRef';
import { useDrawing } from '@/state/drawing';
import { chooseTool, deleteSelected } from '../drawing/actions';

/** Keyboard shortcuts (design/05 §6). Ignored while typing in inputs. */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const ws = useWorkspace.getState();
      const ui = useUi.getState();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) ws.redo();
        else ws.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        ws.redo();
        return;
      }
      if (mod || e.altKey) return;
      const engine = getEngine();
      const w = windowSpec();
      const datasetId = w ? anchorOf(w)?.datasetId : null;
      const hasData = !!datasetId;
      switch (e.key) {
        case 'c':
        case 'C': {
          const meta = datasetId ? useDatasets.getState().metas[datasetId] : null;
          if (hasData && !meta?.synthetic) updateAnchor((s) => void (s.display = 'candle'));
          break;
        }
        case 'l':
        case 'L':
          if (hasData) updateAnchor((s) => void (s.display = 'line'));
          break;
        case 'm':
        case 'M':
          if (hasData) toggleMeasure();
          break;
        case 'Escape':
          if (useDrawing.getState().tool) chooseTool(null);
          else if (!cancelMeasure() && ui.settingsOpen) ui.set({ settingsOpen: false });
          break;
        case 'Delete':
        case 'Backspace':
          if (!deleteSelected()) return;
          e.preventDefault();
          break;
        case '/':
          e.preventDefault();
          ui.set({ settingsOpen: true });
          setTimeout(() => document.querySelector<HTMLButtonElement>('[title="Candle interval"],[title="Sampling step (accuracy)"]')?.click(), 50);
          break;
        case 'ArrowLeft':
          engine?.scrollBars(e.shiftKey ? 20 : 1);
          break;
        case 'ArrowRight':
          engine?.scrollBars(e.shiftKey ? -20 : -1);
          break;
        case '+':
        case '=':
          engine?.zoom(1.25);
          break;
        case '-':
          engine?.zoom(0.8);
          break;
        case 'End':
          engine?.scrollToLatest();
          break;
        default:
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
