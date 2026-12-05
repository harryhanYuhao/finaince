'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { KlcEngine } from '@/render/klc/KlcEngine';
import { resolveTimeFrame, resolveWindow } from '@/pipeline/resolve';
import { patchWindow, hoverBus } from '@/state/windows';
import { notify } from '@/state/messages';
import { dataWorker } from '@/workers/client';
import { intervalLongLabel } from '@/core/time/interval';
import { formatDateShort, formatPrice } from '@/render/format';
import { useActiveMeta, useChartTheme, useCompareMetas } from './hooks';
import { getEngine, setEngine } from './engineRef';
import { useDrawing } from '@/state/drawing';
import { editText, moveAnnotation } from '../drawing/actions';
import { useChartView, useWindowId, useWindowSpec, useWindowUi } from './window';
import { updateWindow, useWorkspace } from '@/state/workspace';
import { linkedWith } from '@/core/model/layout';
import type { TimeRange } from '@/core/model/types';
import { setPaneHeights, type WindowSpec } from '@/core/model/spec';

/** Linked windows show the crosshair at the same time (design/09 §2.3). */
function followCrosshair(windowId: string, time: number | null): void {
  for (const id of linkedWith(useWorkspace.getState().content.links, 'crosshair', windowId)) getEngine(id)?.linkCrosshair(time);
}

/** Until when a window is following another's time range: its own resulting move isn't passed on. */
const followingUntil = new Map<string, number>();
const FOLLOW_MS = 500;

/** Linked windows move to the same dates when one is panned or zoomed (design/09 §2.3). */
function followTimeRange(windowId: string, r: TimeRange): void {
  const now = Date.now();
  if (now < (followingUntil.get(windowId) ?? 0)) return;
  for (const id of linkedWith(useWorkspace.getState().content.links, 'timeRange', windowId)) {
    followingUntil.set(id, now + FOLLOW_MS);
    getEngine(id)?.showRange(r);
  }
}

/** Hosts the KLineChart engine; React only re-applies the spec when it changes (design/05 §5.2). */
export function ChartHost() {
  const windowId = useWindowId();
  const ref = useRef<HTMLDivElement>(null);
  const [engine, setLocalEngine] = useState<KlcEngine | null>(null);
  const [width, setWidth] = useState(0);
  const win = useWindowSpec();
  const spec = useChartView();
  const meta = useActiveMeta();
  const theme = useChartTheme();
  const rangeNonce = useWindowUi((w) => w.rangeNonce);
  const drawingsHidden = useWindowUi((w) => w.drawingsHidden);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const hover = hoverBus(windowId);
    const e = new KlcEngine({
      onVisibleRange: (r) => {
        patchWindow(windowId, { visibleRange: r });
        followTimeRange(windowId, r);
      },
      onLoading: (busy) => patchWindow(windowId, { loading: busy }),
      onOverflow: (info) => patchWindow(windowId, { overflow: info }),
      onError: (message) => notify('error', message),
      onLastBar: (bar) => patchWindow(windowId, { lastBar: bar }),
      onHover: (bar, linked) => {
        hover.emit(bar);
        if (!linked) followCrosshair(windowId, bar?.time ?? null);
      },
      onCompareIssues: (ids) => patchWindow(windowId, { compareIssues: ids }),
      onAnnotationMoved: (id, points) => moveAnnotation(windowId, id, points),
      onAnnotationSelected: (id) => {
        const sel = useDrawing.getState().selected;
        if (id) useDrawing.getState().set({ selected: { windowId, id } });
        else if (sel?.windowId === windowId) useDrawing.getState().set({ selected: null });
      },
      onAnnotationEdit: (id) => editText(windowId, id),
      onPaneHeights: (heights) => updateWindow((w) => setPaneHeights(w as WindowSpec, heights), { windowId, group: 'pane-heights' }),
    });
    e.mount(el);
    setEngine(windowId, e);
    if (process.env.NODE_ENV !== 'production') (window as unknown as { __fxEngine?: KlcEngine }).__fxEngine = e;
    setLocalEngine(e);
    // Measure synchronously too: ResizeObserver doesn't fire in background tabs.
    setWidth(Math.round(el.clientWidth / 40) * 40);
    const ro = new ResizeObserver(([entry]) => {
      // Quantise so the "Auto" step isn't recomputed on every pixel of a resize.
      setWidth(Math.round(entry.contentRect.width / 40) * 40);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      setEngine(windowId, null);
      e.destroy();
      hover.emit(null);
    };
  }, [windowId]);

  const plotWidth = Math.max(200, width - 72);
  const compareMetas = useCompareMetas();
  // One interval for every series in the window (design/09 §6.2).
  const derivation = useMemo(() => (meta && spec ? resolveWindow(spec, meta, compareMetas, plotWidth) : null), [spec, meta, compareMetas, plotWidth]);
  const dspec = derivation?.anchor ?? null;
  const timeFrame = spec?.timeFrame;
  const range = useMemo(() => (meta && timeFrame ? resolveTimeFrame(timeFrame, meta) : null), [timeFrame, meta]);

  useEffect(() => {
    patchWindow(windowId, { derivation: dspec });
  }, [windowId, dspec]);

  useEffect(() => {
    if (!engine || !win || !spec || !meta || !derivation || !range || width === 0) return;
    engine.apply({ spec, window: win, meta, theme, dspec: derivation.anchor, compareSpecs: derivation.compares, range, rangeNonce, drawingsHidden });
  }, [engine, win, spec, meta, theme, derivation, range, rangeNonce, width, drawingsHidden]);

  // Visible-range statistics from the worker (design/04 §4).
  const visible = useWindowUi((w) => w.visibleRange);
  useEffect(() => {
    if (!dspec || !visible) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const stats = await dataWorker().stats(dspec, visible.from, visible.to);
        if (!cancelled) patchWindow(windowId, { stats });
      } catch {
        // The dataset was removed or replaced meanwhile; the next range change retries.
        if (!cancelled) patchWindow(windowId, { stats: null });
      }
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [windowId, dspec, visible]);

  const summary = meta && spec
    ? `${meta.displayName} ${spec.chartType === 'candle' ? 'candlestick' : 'line'} chart, ${dspec ? intervalLongLabel(dspec.interval).toLowerCase() : ''}, from ${formatDateShort(meta.range.from)} to ${formatDateShort(meta.range.to)}`
    : 'Empty chart';
  const stats = useWindowUi((w) => w.stats);
  const label = stats && meta ? `${summary}. Last ${formatPrice(stats.lastClose, meta.precision)}.` : summary;

  return <div ref={ref} role="img" aria-label={label} className="absolute inset-0" />;
}
