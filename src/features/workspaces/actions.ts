'use client';

// Workspace lifecycle (design/08 §1): open, create, duplicate, delete, export/import, autosave.

import { create } from 'zustand';
import { anchorOf, newWindow, priceSeriesOf, type WindowSpec } from '@/core/model/spec';
import {
  HANDOFF_KEY,
  decodeHandoff,
  docData,
  newId,
  newWorkspace,
  parseWorkspace,
  refFromOrigin,
  sameData,
  type Handoff,
  type WorkspaceDoc,
} from '@/core/model/workspace';
import { deleteWorkspace as dbDelete, getWorkspace, listWorkspaces, putWorkspace } from '@/platform/workspaceStore';
import { downloadText } from '@/platform/export';
import { updateAnchor, useWorkspace, LEGACY_WORKSPACE_KEY, type OpenWorkspace } from '@/state/workspace';
import { activeWindowId, dropHoverBus, useWindows } from '@/state/windows';
import { cancelMeasure } from '../workspace/engineRef';
import { useDatasets } from '@/state/datasets';
import { useUi } from '@/state/ui';
import { notify } from '@/state/messages';
import { loadDatasetList, loadFromMassive, loadSample, resolveData, resolveSeriesData } from '../data-import/actions';

const LAST_KEY = 'finaince.lastWorkspace';
const AUTOSAVE_MS = 800;

/** Saved workspaces, newest first (for the menu and the start screen). */
export const useWorkspaceList = create<{ items: WorkspaceDoc[]; loaded: boolean }>()(() => ({ items: [], loaded: false }));

export async function refreshList(): Promise<void> {
  try {
    useWorkspaceList.setState({ items: await listWorkspaces(), loaded: true });
  } catch {
    useWorkspaceList.setState({ loaded: true });
  }
}

/** The open workspace as a document. */
export function currentDoc(now = Date.now()): WorkspaceDoc | null {
  const { current, content } = useWorkspace.getState();
  if (!current) return null;
  const active = activeWindowId();
  return {
    format: 'finaince.workspace',
    version: 2,
    id: current.id,
    name: current.name,
    createdAt: current.createdAt,
    updatedAt: now,
    layout: content.layout,
    windows: content.windows,
    activeWindowId: content.windows.some((w) => w.id === active) ? active : content.windows[0].id,
    links: content.links,
  };
}

// ---------------------------------------------------------------------------------- autosave

let timer: ReturnType<typeof setTimeout> | null = null;
let autosaveStarted = false;

async function saveNow(): Promise<void> {
  timer = null;
  const doc = currentDoc();
  const ws = useWorkspace.getState();
  // Empty new workspaces are not saved, so "New" doesn't litter the list.
  if (!doc || (!ws.current?.saved && docData(doc).length === 0)) return;
  try {
    await putWorkspace(doc);
    if (!ws.current?.saved) useWorkspace.getState().setCurrent({ saved: true });
    localStorage.setItem(LAST_KEY, doc.id);
    void refreshList();
  } catch (e) {
    notify('error', `The workspace could not be saved: ${(e as Error).message}`);
  }
}

function startAutosave(): void {
  if (autosaveStarted) return;
  autosaveStarted = true;
  useWorkspace.subscribe((s, prev) => {
    if (s.content === prev.content && s.current?.name === prev.current?.name && s.current?.id === prev.current?.id) return;
    if (!s.current) return;
    // Rebinding a dataset is not a change worth saving on its own, but saving is harmless.
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void saveNow(), AUTOSAVE_MS);
  });
  window.addEventListener('pagehide', () => {
    if (timer) {
      clearTimeout(timer);
      void saveNow();
    }
  });
}

/** Save pending changes before switching workspaces. */
async function flush(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    await saveNow();
  }
}

// ------------------------------------------------------------------------------- open/create

function identity(doc: WorkspaceDoc, saved: boolean): OpenWorkspace {
  return { id: doc.id, name: doc.name, createdAt: doc.createdAt, saved };
}

export async function openDoc(doc: WorkspaceDoc, saved = true): Promise<void> {
  await flush();
  const win = doc.windows.find((w) => w.id === doc.activeWindowId) ?? doc.windows[0];
  useUi.getState().set({ dataProblem: null, settingsOpen: false });
  // The previous workspace's window state goes (a window kept under the same id is reset).
  const windows = useWindows.getState();
  const keep = new Set(doc.windows.map((w) => w.id));
  for (const id of Object.keys(windows.byId)) {
    cancelMeasure(id);
    windows.remove(id);
    if (!keep.has(id)) dropHoverBus(id);
  }
  useWindows.setState({ activeId: win.id, maximised: null });
  useWorkspace.getState().open(identity(doc, saved), { layout: doc.layout, windows: doc.windows, links: doc.links });
  if (saved) localStorage.setItem(LAST_KEY, doc.id);
  // The active window's main series first: its problems show in the chart area.
  await resolveData(anchorOf(win)?.data ?? null);
  // Then every other series of every window; a missing one leaves its chart working (design/09 §5).
  const missing: string[] = [];
  await Promise.all(
    doc.windows.flatMap((w) =>
      priceSeriesOf(w)
        .filter((s) => w !== win || s !== anchorOf(w))
        .map(async (s) => {
          const err = await resolveSeriesData(w.id, s.id, s.data);
          if (err) missing.push(err);
        }),
    ),
  );
  if (missing.length) notify('warn', `Some chart data couldn't be loaded: ${missing.join(' ')}`);
}

export async function openWorkspace(id: string): Promise<void> {
  const doc = await getWorkspace(id);
  if (!doc) {
    notify('error', 'That workspace could not be found.');
    void refreshList();
    return;
  }
  await openDoc(doc);
}

/** A new, empty workspace (saved once it has data). */
export async function createWorkspace(window: WindowSpec = newWindow(), name?: string): Promise<void> {
  await openDoc(newWorkspace(name, window), false);
}

export async function duplicateWorkspace(): Promise<void> {
  const doc = currentDoc();
  if (!doc) return;
  const copy: WorkspaceDoc = { ...doc, id: newId('w'), name: `${doc.name} (copy)`, createdAt: Date.now(), updatedAt: Date.now() };
  await putWorkspace(copy);
  await openDoc(copy);
  void refreshList();
  notify('success', `Opened a copy: ${copy.name}`);
}

export function renameWorkspace(name: string): void {
  const n = name.trim().slice(0, 200);
  if (n) useWorkspace.getState().setCurrent({ name: n });
}

export async function removeWorkspace(id: string): Promise<void> {
  await dbDelete(id);
  if (useWorkspace.getState().current?.id === id) {
    if (timer) clearTimeout(timer);
    timer = null;
    localStorage.removeItem(LAST_KEY);
    const next = (await listWorkspaces())[0];
    if (next) await openDoc(next);
    else await createWorkspace();
  }
  void refreshList();
}

// ----------------------------------------------------------------------------- export/import

export function exportWorkspace(): void {
  const doc = currentDoc();
  if (!doc) return;
  const local = docData(doc).some((r) => r.kind === 'local');
  // Bindings are device-specific; the data reference is what travels.
  const portable = structuredClone(doc);
  for (const w of portable.windows) for (const s of priceSeriesOf(w)) s.datasetId = null;
  downloadText(JSON.stringify(portable, null, 2), `${doc.name}.finaince.json`, 'application/json');
  if (local) notify('info', 'Exported the workspace. Charts from your own files will ask for those files when opened on another device.');
}

export async function importWorkspaceFile(file: File): Promise<void> {
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    notify('error', `${file.name} is not a workspace file (it isn't valid JSON).`);
    return;
  }
  const r = parseWorkspace(raw);
  if (!r.ok) {
    notify('error', r.reason);
    return;
  }
  const doc = r.doc;
  // Never overwrite: an id that already exists gets a new one.
  if (await getWorkspace(doc.id)) doc.id = newId('w');
  doc.updatedAt = Date.now();
  await putWorkspace(doc);
  await openDoc(doc);
  void refreshList();
  notify('success', `Imported workspace: ${doc.name}`);
}

// -------------------------------------------------------------------------------------- entry

/** Open data handed over by another page (design/08 §1.4). */
async function applyHandoff(h: Handoff): Promise<void> {
  const existing = (await listWorkspaces()).find((d) => docData(d).some((r) => sameData(r, h.data)));
  if (existing) {
    await openDoc(existing);
  } else {
    await createWorkspace(undefined, h.name);
    const err =
      h.data.kind === 'sample'
        ? await loadSample({ quiet: true })
        : h.data.kind === 'massive'
          ? await loadFromMassive(h.data, { quiet: true })
          : await resolveData(h.data);
    if (err) useUi.getState().set({ dataProblem: { ref: h.data, message: err } });
  }
  updateAnchor((s, w) => {
    if (h.chartType) s.display = h.chartType;
    if (h.range) w.timeFrame = { preset: h.range };
  });
}

let entering: Promise<void> | null = null;

/**
 * Opening the chart tool: hand-off, else the workspace already open (returning from another page),
 * else the last workspace, else an upgrade, else empty.
 */
export function enterChartTool(): Promise<void> {
  // React strict mode runs effects twice in development; share the run in progress.
  entering ??= enter().finally(() => {
    entering = null;
  });
  return entering;
}

async function enter(): Promise<void> {
  startAutosave();
  const handoff = decodeHandoff(localStorage.getItem(HANDOFF_KEY));
  localStorage.removeItem(HANDOFF_KEY);
  const alreadyOpen = useWorkspace.getState().current !== null;
  if (!alreadyOpen) useDatasets.getState().setStatus('loading');
  await Promise.all([loadDatasetList(), refreshList()]);
  if (handoff) return applyHandoff(handoff);
  if (alreadyOpen) return;

  const lastId = localStorage.getItem(LAST_KEY);
  const last = lastId ? await getWorkspace(lastId) : null;
  if (last) return openDoc(last);

  // Upgrade the pre-workspace single chart once (design/08 §1.3).
  const legacy = localStorage.getItem(LEGACY_WORKSPACE_KEY);
  if (legacy) {
    localStorage.removeItem(LEGACY_WORKSPACE_KEY);
    try {
      const r = parseWorkspace(JSON.parse(legacy));
      if (r.ok) {
        const doc = r.doc;
        // Old specs had no data reference; recover it from the dataset they showed.
        const anchor = anchorOf(doc.windows[0]);
        const meta = anchor?.datasetId ? useDatasets.getState().metas[anchor.datasetId] : undefined;
        if (anchor && meta && !anchor.data) {
          anchor.data = refFromOrigin(meta.origin, meta.id);
          doc.name = `${meta.symbol} chart`;
        }
        if (anchor?.data) {
          await putWorkspace(doc);
          void refreshList();
          return openDoc(doc);
        }
      }
    } catch {
      // Unreadable old state: start fresh.
    }
  }

  const newest = useWorkspaceList.getState().items[0];
  if (newest) return openDoc(newest);
  await createWorkspace();
}
