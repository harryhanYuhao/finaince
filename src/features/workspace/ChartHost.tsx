'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { KlcEngine } from '@/render/klc/KlcEngine';
import { resolveDerivation, resolveTimeFrame } from '@/pipeline/resolve';
import { patchWindow, hoverBus } from '@/state/windows';
import { notify } from '@/state/messages';
import { dataWorker } from '@/workers/client';
import { intervalLongLabel } from '@/core/time/interval';
import { formatDateShort, formatPrice } from '@/render/format';
import { useActiveMeta, useChartTheme } from './hooks';
import { setEngine } from './engineRef';
import { useChartView, useWindowId, useWindowUi } from './window';

/** Hosts the KLineChart engine; React only re-applies the spec when it changes (design/05 §5.2). */
export function ChartHost() {
  const windowId = useWindowId();
  const ref = useRef<HTMLDivElement>(null);
  const [engine, setLocalEngine] = useState<KlcEngine | null>(null);
  const [width, setWidth] = useState(0);
  const spec = useChartView();
  const meta = useActiveMeta();
  const theme = useChartTheme();
  const rangeNonce = useWindowUi((w) => w.rangeNonce);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const hover = hoverBus(windowId);
    const e = new KlcEngine({
      onVisibleRange: (r) => patchWindow(windowId, { visibleRange: r }),
      onLoading: (busy) => patchWindow(windowId, { loading: busy }),
      onOverflow: (info) => patchWindow(windowId, { overflow: info }),
      onError: (message) => notify('error', message),
      onLastBar: (bar) => patchWindow(windowId, { lastBar: bar }),
      onHover: (bar) => hover.emit(bar),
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
  const dspec = useMemo(() => (meta && spec ? resolveDerivation(spec, meta, plotWidth) : null), [spec, meta, plotWidth]);
  const timeFrame = spec?.timeFrame;
  const range = useMemo(() => (meta && timeFrame ? resolveTimeFrame(timeFrame, meta) : null), [timeFrame, meta]);

  useEffect(() => {
    patchWindow(windowId, { derivation: dspec });
  }, [windowId, dspec]);

  useEffect(() => {
    if (!engine || !spec || !meta || !dspec || !range || width === 0) return;
    engine.apply({ spec, meta, theme, dspec, range, rangeNonce });
  }, [engine, spec, meta, theme, dspec, range, rangeNonce, width]);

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
