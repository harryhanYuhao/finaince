import { create } from 'zustand';
import type { MappingPreview } from '@/core/ingest/ingest';
import type { DataRef } from '@/core/model/spec';
import type { DatasetMeta } from '@/core/model/types';

export interface PendingMapping {
  bytes: ArrayBuffer;
  fileName: string;
  preview: MappingPreview;
  /** Where the data goes once mapped; the open chart's main series when absent. */
  onLoaded?: (meta: DatasetMeta) => void;
}

interface UiState {
  settingsOpen: boolean;
  dataNotesOpen: boolean;
  exportOpen: boolean;
  massiveOpen: boolean;
  /** The open chart's data couldn't be loaded (design/08 §1.1). */
  dataProblem: { ref: DataRef | null; message: string } | null;
  pendingMapping: PendingMapping | null;
  set: (patch: Partial<Omit<UiState, 'set'>>) => void;
}

export const useUi = create<UiState>()((set) => ({
  settingsOpen: false,
  dataNotesOpen: false,
  exportOpen: false,
  massiveOpen: false,
  dataProblem: null,
  pendingMapping: null,
  set: (patch) => set(patch),
}));
