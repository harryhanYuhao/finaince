'use client';

// Compare mode (design/09 §5–7): add, remove and move the series compared in a window.

import { MAX_COMPARE, addCompareSeries, anchorOf, compareSeriesOf, moveSeries, removeSeries, type WindowSpec } from '@/core/model/spec';
import { refFromOrigin } from '@/core/model/workspace';
import type { DatasetMeta } from '@/core/model/types';
import { checkTarget, intervalLongLabel } from '@/core/time/interval';
import { useDatasets } from '@/state/datasets';
import { notify } from '@/state/messages';
import { activeWindowId, windowState } from '@/state/windows';
import { updateWindow, windowSpec } from '@/state/workspace';
import { dataWorker } from '@/workers/client';
import { importFile, loadSample } from '../data-import/actions';

/** Add a loaded dataset as a compare series of a window (the active one by default). */
export function addCompare(meta: DatasetMeta, windowId: string = activeWindowId()): void {
  const w = windowSpec(windowId);
  const anchor = w ? anchorOf(w) : null;
  const anchorMeta = anchor?.datasetId ? useDatasets.getState().metas[anchor.datasetId] : undefined;
  if (!w || !anchor || !anchorMeta) {
    notify('error', 'Load data for the chart first, then add series to compare.');
    return;
  }
  const others = compareSeriesOf(w);
  if (anchor.datasetId === meta.id || others.some((s) => s.datasetId === meta.id)) {
    notify('info', `${meta.symbol} is already in this chart.`);
    return;
  }
  if (others.length >= MAX_COMPARE) {
    notify('error', `A chart compares up to ${MAX_COMPARE} series. Remove one first.`);
    return;
  }
  // One time axis needs an interval both can be built at (design/09 §6.2).
  if (!checkTarget(meta.baseInterval, anchorMeta.baseInterval).ok && !checkTarget(anchorMeta.baseInterval, meta.baseInterval).ok) {
    notify(
      'error',
      `${meta.symbol} (${intervalLongLabel(meta.baseInterval).toLowerCase()}) and ${anchorMeta.symbol} (${intervalLongLabel(anchorMeta.baseInterval).toLowerCase()}) can't share a time axis: neither interval can be built from the other.`,
    );
    return;
  }
  useDatasets.getState().setMeta(meta);
  updateWindow((d) => void addCompareSeries(d as WindowSpec, refFromOrigin(meta.origin, meta.id), meta.id), { windowId });
  const shown = windowState(windowId).derivation?.interval;
  if (shown && !checkTarget(meta.baseInterval, shown).ok) {
    notify('info', `The chart now shows ${intervalLongLabel(meta.baseInterval).toLowerCase()} bars: ${meta.symbol} has no finer data.`);
  }
}

export async function addCompareFromDevice(datasetId: string): Promise<void> {
  const meta = await dataWorker().restore(datasetId);
  if (meta) addCompare(meta);
  else notify('error', 'That data is no longer saved on this device.');
}

export async function addCompareSample(): Promise<void> {
  const err = await loadSample({ quiet: true, onLoaded: (m) => addCompare(m) });
  if (err) notify('error', err);
}

export async function addCompareFile(file: File): Promise<void> {
  await importFile(file, { quiet: true, onLoaded: (m) => addCompare(m) });
}

export function removeCompare(seriesId: string, windowId: string = activeWindowId()): void {
  updateWindow((d) => void removeSeries(d as WindowSpec, seriesId), { windowId });
}

/** Move a series to its own pane, or back to the first pane (design/09 §4). */
export function moveCompare(seriesId: string, target: 'new' | 'first', windowId: string = activeWindowId()): void {
  updateWindow((d) => {
    const w = d as WindowSpec;
    if (!moveSeries(w, seriesId, target === 'new' ? 'new' : w.panes[0].id)) notify('error', "That series can't move there.");
  }, { windowId });
}
