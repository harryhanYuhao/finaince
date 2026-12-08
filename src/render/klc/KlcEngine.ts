// ChartEngine implementation on KLineChart (design/05 §5.1).
// Only this folder imports 'klinecharts'. React talks to the engine through `apply` and callbacks.

import { dispose, init, type Chart, type DataLoader, type KLineData, type Period } from 'klinecharts';
import { BarFlag, type DatasetMeta, type TimeRange } from '@/core/model/types';
import { derivationKey, paneShares, type AnnotationStyle, type AnnotationTool, type ChartView, type DerivationSpec, type WindowSpec } from '@/core/model/spec';
import { intervalMs } from '@/core/time/interval';
import { CANDLE_MIN_READABLE_PX, LINE_MIN_SLOT_PX, MAX_BAR_SPACE_PX } from '@/pipeline/resolve';
import type { RenderPage } from '@/pipeline/derive';
import { dataWorker } from '@/workers/client';
import type { HoverBar } from '../events';
import { formatBarTime, zoneFor } from '../format';
import type { ChartTheme } from '../theme';
import { FX_COMPARE, FX_GAP, FX_LINE, FX_MEASURE, FX_PERCENT, FX_SERIES, FX_TEXT, INDEXED_100, cmpAt, rebase, registerKlcExtensions, visibleBars, type FxCompareExtend, type FxLineExtend, type FxTextExtend } from './register';
import { buildStyles } from './styles';
import { resolveColor, withAlpha } from '../theme';

const CANDLE_PANE = 'candle_pane';
const MIN_PANE_PX = 40;
/** How long a divider must rest before its new heights are reported. */
const PANE_DRAG_SETTLE_MS = 250;
const PAGE_SIZE = 20_000;
const OLDER_PAGE = 5_000;
const RIGHT_OFFSET_PX = 24;

export interface EngineInput {
  spec: ChartView;
  /** The window's panes and series (design/09 §4); `spec` is its main series. */
  window: WindowSpec;
  meta: DatasetMeta;
  theme: ChartTheme;
  dspec: DerivationSpec;
  /** Range to show (time-frame preset or custom range). */
  range: TimeRange;
  /** Increments when the user re-selects the same time frame, forcing a re-show. */
  rangeNonce: number;
  /** Derivations of `spec.compares`, same order; null when one can't be shown (design/09 §6). */
  compareSpecs: (DerivationSpec | null)[];
  /** "Hide all" drawings of this window (design/09 §8.1); not saved. */
  drawingsHidden: boolean;
}

/** A drawing's points as KLineChart wants them. */
export interface DrawnPoint {
  time: number;
  value: number;
}

export interface EngineCallbacks {
  onVisibleRange: (r: TimeRange) => void;
  onLoading: (busy: boolean) => void;
  onOverflow: (info: { shown: number; total: number } | null) => void;
  onError: (message: string) => void;
  onLastBar: (bar: HoverBar | null) => void;
  /**
   * The bar under the crosshair, or null when it leaves the chart. Fires on every mouse move.
   * `linked` is true when another window's crosshair put it there (design/09 §2.3).
   */
  onHover: (bar: HoverBar | null, linked?: boolean) => void;
  /** The user dragged a pane divider: pane heights in px, by spec pane id. */
  onPaneHeights: (heights: Record<string, number>) => void;
  /** Compare series that can't be re-based in view (values ≤ 0), by series id. */
  onCompareIssues: (seriesIds: string[]) => void;
  /** A saved drawing was dragged to new points (design/09 §8.2). */
  onAnnotationMoved: (id: string, points: DrawnPoint[]) => void;
  /** A drawing was selected, or the selection cleared (null). */
  onAnnotationSelected: (id: string | null) => void;
  /** A text or note was double-clicked, to edit its text. */
  onAnnotationEdit: (id: string) => void;
}

/** KLineChart overlay per drawing tool (design/09 §8.1). */
const OVERLAY: Record<AnnotationTool, string> = {
  segment: 'segment',
  ray: 'rayLine',
  hline: 'horizontalStraightLine',
  vline: 'verticalStraightLine',
  channel: 'priceChannelLine',
  fib: 'fibonacciLine',
  text: FX_TEXT,
  note: FX_TEXT,
};

function overlayStyles(tool: AnnotationTool, style: AnnotationStyle, theme: ChartTheme) {
  const color = resolveColor(style.color, theme);
  const dashed = style.dash !== 'solid';
  const line = { color, size: style.width, style: dashed ? ('dashed' as const) : ('solid' as const), dashedValue: style.dash === 'dot' ? [2, 3] : [6, 4] };
  return {
    line,
    point: { color, borderColor: color, activeColor: color, activeBorderColor: color },
    polygon: { color: withAlpha(color, 0.08) },
    text: { color, size: Math.round(11 * theme.scale) },
    // Fibonacci levels are labelled; the fill between channel lines stays faint.
    ...(tool === 'fib' ? { text: { color, size: Math.round(11 * theme.scale), backgroundColor: 'transparent' } } : {}),
  };
}

function textExtend(tool: AnnotationTool, style: AnnotationStyle, text: string | undefined, theme: ChartTheme): FxTextExtend | undefined {
  if (tool !== 'text' && tool !== 'note') return undefined;
  return { text: text ?? '', note: tool === 'note', color: resolveColor(style.color, theme), onColor: theme.bg, scale: theme.scale };
}

function toPoints(points: { timestamp?: number; value?: number }[]): DrawnPoint[] {
  return points.filter((p) => p.timestamp !== undefined && p.value !== undefined).map((p) => ({ time: p.timestamp!, value: p.value! }));
}

function toKLineData(p: RenderPage): KLineData[] {
  const out: KLineData[] = new Array(p.time.length);
  for (let i = 0; i < p.time.length; i++) {
    out[i] = {
      timestamp: p.time[i],
      open: p.open[i],
      high: p.high[i],
      low: p.low[i],
      close: p.close[i],
      volume: p.volume && Number.isFinite(p.volume[i]) ? p.volume[i] : undefined,
      line: p.line ? p.line[i] : p.close[i],
      smooth: p.smooth && Number.isFinite(p.smooth[i]) ? p.smooth[i] : null,
      flags: p.flags[i],
      cmp: p.compare ? p.compare.map((c) => c[i]) : undefined,
    };
  }
  return out;
}

function lowerBound(list: KLineData[], t: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid].timestamp < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class KlcEngine {
  private chart: Chart | null = null;
  private el: HTMLElement | null = null;
  private input: EngineInput | null = null;
  private applied = {
    datasetId: '',
    /** Dataset id + import time: a re-fetch keeps the id but changes the bars. */
    dataKey: '',
    dkey: '',
    styleKey: '',
    scale: '',
    panes: '',
    heights: '',
    compare: '',
    zone: '',
    formatKey: '',
    lineKey: '',
    rangeKey: '',
    gapsKey: '',
  };
  private generation = 0;
  private hasOlder = false;
  private pendingRange: TimeRange | null = null;
  /** True between a reset and its 'init' page arriving; range requests are queued meanwhile. */
  private initPending = false;
  private initMinTime: number | null = null;
  private visible: TimeRange | null = null;
  private visibleTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeObserver: ResizeObserver | null = null;
  /** KLineChart pane id → spec pane id, for the panes we created (not the price pane). */
  private extraPanes = new Map<string, string>();
  private dragTimer: ReturnType<typeof setTimeout> | null = null;
  /** What each extra pane shows, to rebuild it when that changes. */
  private paneKeys = new Map<string, string>();
  /** Column of `KLineData.cmp` for each of `spec.compares`, -1 when not loaded. */
  private compareCols: number[] = [];
  private lastIssues = '';
  /** Saved drawings shown: id → what was applied (all but the points). */
  private annotationKeys = new Map<string, string>();
  /** The overlay being drawn with a tool, until it is finished or cancelled. */
  private pendingDraw: string | null = null;

  constructor(private cb: EngineCallbacks) {}

  mount(el: HTMLElement): void {
    registerKlcExtensions();
    this.el = el;
    const chart = init(el, {
      zoomAnchor: 'cursor',
      // Our own shortcuts handle zoom/scroll keys (design/05 §6); avoid double handling.
      hotkey: { enabled: false },
      layout: { barSpaceLimit: { min: LINE_MIN_SLOT_PX, max: MAX_BAR_SPACE_PX } },
    });
    if (!chart) throw new Error('KLineChart failed to initialise');
    this.chart = chart;
    chart.setOffsetRightDistance(RIGHT_OFFSET_PX);
    chart.setFormatter({
      formatDate: ({ timestamp, template, type }) => this.formatDate(timestamp, template, type),
      formatBigNumber: (v) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(Number(v)),
    });
    chart.subscribeAction('onCrosshairChange', (data) => {
      const c = data as { kLineData?: KLineData; dataIndex?: number };
      const k = c.kLineData;
      if (!k) {
        this.cb.onHover(null);
        return;
      }
      this.cb.onHover(this.toHover(chart.getDataList(), c.dataIndex ?? -1, k));
    });
    chart.subscribeAction('onVisibleRangeChange', () => this.scheduleVisibleRange());
    chart.subscribeAction('onPaneDrag', () => this.schedulePaneHeights());
    el.addEventListener('mouseleave', this.onMouseLeave);
    this.resizeObserver = new ResizeObserver(() => {
      chart.resize();
      // Heights are shares of the window: re-apply them for the new size.
      this.applied.heights = '';
      this.applyHeights();
    });
    this.resizeObserver.observe(el);
    chart.setDataLoader(this.loader);
  }

  destroy(): void {
    this.resizeObserver?.disconnect();
    this.el?.removeEventListener('mouseleave', this.onMouseLeave);
    if (this.visibleTimer) clearTimeout(this.visibleTimer);
    if (this.dragTimer) clearTimeout(this.dragTimer);
    if (this.el) dispose(this.el);
    this.chart = null;
    this.el = null;
  }

  private onMouseLeave = () => this.cb.onHover(null);

  private toHover(list: KLineData[], index: number, k: KLineData): HoverBar {
    const prev = index > 0 ? list[index - 1] : null;
    const isLine = this.input?.spec.chartType === 'line';
    return {
      time: k.timestamp,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
      volume: k.volume ?? null,
      line: (k.line as number | undefined) ?? null,
      smooth: (k.smooth as number | null | undefined) ?? null,
      flags: (k.flags as number | undefined) ?? BarFlag.Complete,
      prevClose: prev ? ((isLine ? (prev.line as number) : prev.close) ?? null) : null,
      compare: this.compareAt(k),
    };
  }

  // ---------------------------------------------------------------- data loading

  private loader: DataLoader = {
    getBars: async ({ type, timestamp, callback }) => {
      const input = this.input;
      if (!input) {
        callback([], false);
        return;
      }
      if (type === 'backward') {
        // KLineChart v10: 'backward' = newer data. Our data ends at the last bar.
        callback([], { backward: false, forward: this.hasOlder });
        return;
      }
      const gen = this.generation;
      const dspec = input.dspec;
      this.cb.onLoading(true);
      try {
        const worker = dataWorker();
        let maxBars = type === 'init' ? PAGE_SIZE : OLDER_PAGE;
        if (type === 'init' && this.initMinTime !== null) {
          const info = await worker.rangeInfo(dspec, this.initMinTime, Number.MAX_SAFE_INTEGER);
          maxBars = Math.max(PAGE_SIZE, info.count + 50);
          this.initMinTime = null;
        }
        // 'forward' = older data in KLineChart v10; `timestamp` is the oldest loaded bar.
        const compare = input.compareSpecs.filter((c): c is DerivationSpec => c !== null);
        const p = await worker.page(dspec, type === 'forward' ? timestamp : null, maxBars, compare);
        if (gen !== this.generation) return; // superseded; the newer reset already restarted loading
        const data = toKLineData(p);
        if (type === 'init') this.hasOlder = p.hasOlder;
        else this.hasOlder = p.hasOlder;
        callback(data, type === 'init' ? { forward: p.hasOlder, backward: false } : { forward: p.hasOlder });
        setTimeout(() => this.afterLoad(type === 'init'), 0); // not rAF: it pauses in background tabs
      } catch (e) {
        if (gen === this.generation) {
          callback([], false);
          this.cb.onError((e as Error).message ?? String(e));
        }
      } finally {
        if (gen === this.generation) this.cb.onLoading(false);
      }
    },
  };

  private afterLoad(isInit: boolean): void {
    if (isInit) this.initPending = false;
    this.refreshGaps(true);
    const list = this.chart?.getDataList() ?? [];
    this.cb.onLastBar(list.length ? this.toHover(list, list.length - 1, list[list.length - 1]) : null);
    if (isInit) {
      const r = this.pendingRange ?? this.input?.range ?? null;
      this.pendingRange = null;
      if (r) this.showRange(r);
    } else if (this.pendingRange) {
      const r = this.pendingRange;
      this.pendingRange = null;
      this.showRange(r);
    }
    this.scheduleVisibleRange();
  }

  /** Restart loading (new dataset, interval or derivation), optionally keeping a range in view. */
  private reload(keep: TimeRange | null): void {
    const chart = this.chart;
    if (!chart || !this.input) return;
    this.generation++;
    this.initPending = true;
    this.pendingRange = keep;
    if (keep) this.initMinTime = keep.from;
    const { meta, dspec } = this.input;
    if (this.applied.datasetId !== meta.id) {
      this.applied.datasetId = meta.id;
      chart.setSymbol({ ticker: meta.symbol, pricePrecision: meta.precision, volumePrecision: meta.volumePrecision });
    }
    const period: Period = { type: dspec.interval.unit, span: dspec.interval.count };
    chart.setPeriod(period); // triggers resetData → getBars('init')
  }

  // ---------------------------------------------------------------- applying the spec

  apply(input: EngineInput): void {
    const chart = this.chart;
    if (!chart) return;
    const prev = this.input;
    this.input = input;
    const { spec, meta, theme, dspec } = input;

    const zone = zoneFor(spec.displayZone, meta);
    if (zone !== this.applied.zone) {
      this.applied.zone = zone;
      chart.setTimezone(zone);
    }

    const styleKey = JSON.stringify([theme, spec.chartType, spec.candle.style, spec.candle.showIncomplete, spec.line.style, spec.line.width, spec.line.smoothing.method !== 'none', spec.line.showRawGhost, spec.grid]);
    if (styleKey !== this.applied.styleKey) {
      this.applied.styleKey = styleKey;
      chart.setStyles(buildStyles(theme, spec));
    }

    const scaleName = { linear: 'normal', log: 'logarithm', percent: FX_PERCENT, indexed100: INDEXED_100 }[spec.scale];
    const logOk = !meta.report.notes.some((n) => n.code === 'non-positive');
    const finalScale = scaleName === 'logarithm' && !logOk ? 'normal' : scaleName;
    if (finalScale !== this.applied.scale) {
      this.applied.scale = finalScale;
      chart.overrideYAxis({ paneId: CANDLE_PANE, name: finalScale });
    }

    let col = 0;
    this.compareCols = input.compareSpecs.map((c) => (c ? col++ : -1));
    this.applyPanes(input.window, meta, theme);
    this.applyHeights();
    this.applyLineIndicator(spec, theme);
    this.applyCompare(spec, theme);
    this.applyAnnotations(input.window, theme, input.drawingsHidden);

    const dkey = derivationKey(dspec) + JSON.stringify(input.compareSpecs.map((c) => c && derivationKey(c)));
    const rangeKey = JSON.stringify([spec.timeFrame, input.rangeNonce]);
    const dataKey = `${meta.id}:${meta.importedAt}`;
    if (dkey !== this.applied.dkey || meta.id !== this.applied.datasetId || dataKey !== this.applied.dataKey) {
      const sameDataset = prev?.meta.id === meta.id;
      if (this.applied.dataKey && dataKey !== this.applied.dataKey && meta.id === this.applied.datasetId) {
        // Same dataset, new contents: precision or symbol may have changed.
        chart.setSymbol({ ticker: meta.symbol, pricePrecision: meta.precision, volumePrecision: meta.volumePrecision });
      }
      this.applied.dataKey = dataKey;
      const rangeChanged = rangeKey !== this.applied.rangeKey;
      this.applied.dkey = dkey;
      this.applied.rangeKey = rangeKey;
      // Keep the dates in view when only the interval/derivation changes (design/02 §3).
      this.reload(sameDataset && !rangeChanged && this.visible ? this.visible : input.range);
    } else if (rangeKey !== this.applied.rangeKey) {
      this.applied.rangeKey = rangeKey;
      this.showRange(input.range, true);
    }

    const gapsKey = JSON.stringify([spec.showGaps, theme.gap, dkey]);
    if (gapsKey !== this.applied.gapsKey) {
      this.applied.gapsKey = gapsKey;
      this.refreshGaps(false);
    }
  }

  /** KLineChart pane id of a spec pane: the first pane is KLineChart's price pane. */
  private klcPaneId(w: WindowSpec, index: number): string {
    return index === 0 ? CANDLE_PANE : `fx_${w.panes[index].id}`;
  }

  /**
   * Create and remove KLineChart panes to match the window's panes (design/09 §4). Panes after the
   * first hold volume today; volume of data without volume draws nothing, so its pane is left out.
   */
  /**
   * Create and remove KLineChart panes to match the window's panes (design/09 §4): volume, or a
   * series moved to its own pane. Volume of data without volume draws nothing, so its pane is left out.
   */
  private applyPanes(w: WindowSpec, meta: DatasetMeta, theme: ChartTheme): void {
    const chart = this.chart!;
    type Want = { specId: string; key: string; log: boolean; create: () => void };
    const want = new Map<string, Want>();
    const compares = this.input?.spec.compares ?? [];
    w.panes.forEach((p, i) => {
      if (i === 0) return;
      const id = this.klcPaneId(w, i);
      const price = p.series.find((s) => s.kind === 'price');
      const vol = p.series.find((s) => s.kind === 'volume');
      if (price) {
        const col = this.compareCols[compares.findIndex((c) => c.id === price.id)] ?? -1;
        if (col < 0) return;
        const color = resolveColor(price.color, theme);
        want.set(id, {
          specId: p.id,
          key: JSON.stringify(['series', col, color]),
          log: p.scale.log,
          create: () =>
            chart.createIndicator({ name: FX_SERIES, paneId: id, shortName: '', extendData: { col }, styles: { lines: [{ color, size: Math.max(1, theme.scale * 1.5) }] } }, false),
        });
      } else if (vol?.kind === 'volume' && meta.volumeKind !== 'none') {
        want.set(id, {
          specId: p.id,
          key: 'volume',
          log: vol.log,
          create: () => chart.createIndicator({ name: 'VOL', calcParams: [], paneId: id, shortName: 'Volume' }, false),
        });
      }
    });
    const key = JSON.stringify([...want].map(([id, x]) => [id, x.key, x.log]));
    if (key === this.applied.panes) return;
    this.applied.panes = key;
    for (const id of [...this.extraPanes.keys()]) {
      if (!want.has(id)) {
        chart.removeIndicator({ paneId: id });
        this.extraPanes.delete(id);
        this.paneKeys.delete(id);
      }
    }
    // A pane removed or rebuilt loses its drawings in KLineChart: apply them again.
    this.annotationKeys.clear();
    chart.removeOverlay({ groupId: 'fx-annotations' });
    let order = 1;
    for (const [id, x] of want) {
      if (this.paneKeys.get(id) !== x.key) {
        if (this.extraPanes.has(id)) chart.removeIndicator({ paneId: id });
        x.create();
        chart.setPaneOptions({ id, minHeight: MIN_PANE_PX });
        this.extraPanes.set(id, x.specId);
        this.paneKeys.set(id, x.key);
      }
      chart.setPaneOptions({ id, order: order++ });
      chart.overrideYAxis({ paneId: id, name: x.log ? 'logarithm' : 'normal' });
    }
    this.applied.heights = '';
  }

  /** Spec pane id of a KLineChart pane, for drawings. */
  private specPaneId(klcPaneId: string): string | null {
    const w = this.input?.window;
    if (!w) return null;
    return klcPaneId === CANDLE_PANE ? (w.panes[0]?.id ?? null) : (this.extraPanes.get(klcPaneId) ?? null);
  }

  /**
   * Saved drawings as KLineChart overlays (design/09 §8.2). Points are in the pane's own units:
   * in the price pane that is the anchor's price, which the percent and indexed axes only relabel,
   * so a drawing stays on the same prices when the scale changes.
   */
  private applyAnnotations(w: WindowSpec, theme: ChartTheme, hidden: boolean): void {
    const chart = this.chart!;
    const shown = new Set<string>();
    for (const a of w.annotations) {
      const i = w.panes.findIndex((p) => p.id === a.paneId);
      const paneId = i < 0 ? null : this.klcPaneId(w, i);
      if (!paneId || (i > 0 && !this.extraPanes.has(paneId))) continue;
      shown.add(a.id);
      const styles = overlayStyles(a.tool, a.style, theme);
      const extendData = textExtend(a.tool, a.style, a.text, theme);
      const points = a.points.map((p) => ({ timestamp: p.time, value: p.value }));
      const key = JSON.stringify([a.tool, paneId, styles, extendData, a.locked, hidden]);
      if (this.annotationKeys.get(a.id) === key) {
        // Only the points can differ: after a drag (already there) or an undo of one.
        const cur = chart.getOverlays({ id: a.id })[0];
        if (cur && JSON.stringify(toPoints(cur.points)) !== JSON.stringify(a.points)) chart.overrideOverlay({ id: a.id, points });
        continue;
      }
      if (this.annotationKeys.has(a.id)) chart.removeOverlay({ id: a.id });
      chart.createOverlay({
        id: a.id,
        groupId: 'fx-annotations',
        name: OVERLAY[a.tool],
        paneId,
        points,
        lock: a.locked,
        visible: !hidden,
        styles,
        extendData,
        onPressedMoveEnd: ({ overlay }) => this.cb.onAnnotationMoved(a.id, toPoints(overlay.points)),
        onSelected: () => this.cb.onAnnotationSelected(a.id),
        onDeselected: () => this.cb.onAnnotationSelected(null),
        onDoubleClick: () => this.cb.onAnnotationEdit(a.id),
      });
      this.annotationKeys.set(a.id, key);
    }
    for (const id of [...this.annotationKeys.keys()]) {
      if (!shown.has(id)) {
        chart.removeOverlay({ id });
        this.annotationKeys.delete(id);
      }
    }
  }

  /**
   * Arm a drawing tool (design/09 §8.1): the next clicks in this chart draw it, in the pane
   * clicked. `done` gets the pane and points; the drawing is then saved and shown from the spec.
   */
  startDrawing(tool: AnnotationTool, style: AnnotationStyle, magnet: boolean, done: (paneId: string, points: DrawnPoint[]) => void): void {
    const chart = this.chart;
    const theme = this.input?.theme;
    if (!chart || !theme) return;
    this.cancelDrawing();
    this.pendingDraw = chart.createOverlay({
      name: OVERLAY[tool],
      mode: magnet ? 'weak_magnet' : 'normal',
      styles: overlayStyles(tool, style, theme),
      extendData: textExtend(tool, style, '', theme),
      onDrawEnd: ({ overlay }) => {
        const points = toPoints(overlay.points);
        const paneId = this.specPaneId(overlay.paneId);
        this.pendingDraw = null;
        // Not inside KLineChart's own callback: it is still using the overlay.
        setTimeout(() => chart.removeOverlay({ id: overlay.id }), 0);
        if (paneId && points.length) done(paneId, points);
      },
    }) as string | null;
  }

  cancelDrawing(): void {
    if (this.pendingDraw) this.chart?.removeOverlay({ id: this.pendingDraw });
    this.pendingDraw = null;
  }

  /** Compare lines in the price pane (design/09 §5), re-based by the percent or indexed axis. */
  private applyCompare(spec: ChartView, theme: ChartTheme): void {
    const chart = this.chart!;
    const series = spec.compares
      .map((c, k) => ({ id: c.id, col: this.compareCols[k] ?? -1, color: resolveColor(c.color, theme), pane: c.paneIndex }))
      .filter((c) => c.pane === 0 && c.col >= 0)
      .map(({ id, col, color }) => ({ id, col, color }));
    const width = Math.max(1, theme.scale * 1.5);
    const key = series.length ? JSON.stringify([series, width]) : 'off';
    if (key === this.applied.compare) return;
    const had = this.applied.compare !== '' && this.applied.compare !== 'off';
    this.applied.compare = key;
    if (!series.length) {
      if (had) chart.removeIndicator({ name: FX_COMPARE });
      this.reportIssues([]);
      return;
    }
    // Issues of series that left the pane go now, not at the next redraw.
    const ids = new Set(series.map((x) => x.id));
    this.reportIssues(this.lastIssues ? this.lastIssues.split(',').filter((id) => ids.has(id)) : []);
    const ext: FxCompareExtend = { series, width, onIssues: this.reportIssues };
    if (had) chart.overrideIndicator({ name: FX_COMPARE, extendData: ext });
    else chart.createIndicator({ name: FX_COMPARE, paneId: CANDLE_PANE, extendData: ext }, true);
  }

  private reportIssues = (ids: string[]) => {
    const key = ids.join(',');
    if (key === this.lastIssues) return;
    this.lastIssues = key;
    this.cb.onCompareIssues(ids);
  };

  /** Compare values at a bar, with % from each series' first value on screen. */
  private compareAt(k: KLineData): HoverBar['compare'] {
    const chart = this.chart;
    const n = this.input?.spec.compares.length ?? 0;
    if (!chart || !n) return [];
    const cols = this.compareCols.slice(0, n);
    const r = rebase(chart, cols);
    const compares = this.input!.spec.compares;
    return cols.map((col, i) => {
      const value = col < 0 ? null : cmpAt(k, col);
      // % only where the series is re-based: in the price pane, with positive values in view.
      const base = compares[i].paneIndex === 0 && !r?.blocked[i] ? (r?.bases[i] ?? null) : null;
      return { value, pct: value !== null && base ? (value / base - 1) * 100 : null };
    });
  }

  /** Size the panes from their shares of the window; the price pane takes what is left. */
  private applyHeights(): void {
    const chart = this.chart;
    const w = this.input?.window;
    if (!chart || !w || this.extraPanes.size === 0) return;
    const shares = paneShares(w);
    const shown = w.panes.map((_, i) => ({ id: this.klcPaneId(w, i), share: shares[i] })).filter((p, i) => i === 0 || this.extraPanes.has(p.id));
    // Measure the container, not the panes: after a resize KLineChart lays panes out later.
    const total = (this.el?.clientHeight ?? 0) - (chart.getSize('x_axis_pane')?.height ?? 0);
    if (total <= 0) return;
    const key = JSON.stringify([total, shown]);
    if (key === this.applied.heights) return;
    this.applied.heights = key;
    const shareSum = shown.reduce((a, p) => a + p.share, 0);
    for (const p of shown.slice(1)) chart.setPaneOptions({ id: p.id, height: Math.max(MIN_PANE_PX, Math.round((p.share / shareSum) * total)) });
  }

  /** Report pane heights once a divider drag has settled (KLineChart reports every mouse move). */
  private schedulePaneHeights(): void {
    if (this.dragTimer) clearTimeout(this.dragTimer);
    this.dragTimer = setTimeout(() => {
      this.dragTimer = null;
      const chart = this.chart;
      const w = this.input?.window;
      if (!chart || !w) return;
      const heights: Record<string, number> = {};
      w.panes.forEach((p, i) => {
        const id = this.klcPaneId(w, i);
        if (i === 0 || this.extraPanes.has(id)) heights[p.id] = chart.getSize(id)?.height ?? 0;
      });
      // Panes that aren't drawn (volume of data without volume) keep their stored share.
      const drawnPx = Object.values(heights).reduce((a, b) => a + b, 0);
      const drawnShare = w.panes.filter((p) => p.id in heights).reduce((a, p) => a + p.height, 0) || 1;
      for (const p of w.panes) if (!(p.id in heights)) heights[p.id] = (p.height / drawnShare) * drawnPx;
      this.cb.onPaneHeights(heights);
    }, PANE_DRAG_SETTLE_MS);
  }

  private applyLineIndicator(spec: ChartView, theme: ChartTheme): void {
    const chart = this.chart!;
    const smoothing = spec.line.smoothing.method !== 'none';
    const rawStyle = spec.chartType === 'line' && (spec.line.style === 'step' || spec.line.style === 'baseline') ? spec.line.style : 'none';
    const want = spec.chartType === 'line' && (smoothing || rawStyle !== 'none');
    const ext: FxLineExtend = {
      rawStyle: rawStyle === 'none' || (smoothing && !spec.line.showRawGhost) ? 'none' : rawStyle,
      rawColor: smoothing ? theme.ghost : theme.accent,
      upColor: smoothing ? withAlpha(theme.up, 0.5) : theme.up,
      downColor: smoothing ? withAlpha(theme.down, 0.5) : theme.down,
      upFill: withAlpha(theme.up, smoothing ? 0.06 : 0.14),
      downFill: withAlpha(theme.down, smoothing ? 0.06 : 0.14),
      showSmooth: smoothing,
      smoothColor: theme.accent,
      width: spec.line.width,
    };
    const lineKey = want ? JSON.stringify(ext) : 'off';
    if (lineKey === this.applied.lineKey) return;
    const had = this.applied.lineKey !== '' && this.applied.lineKey !== 'off';
    this.applied.lineKey = lineKey;
    if (!want) {
      if (had) chart.removeIndicator({ name: FX_LINE });
      return;
    }
    if (had) chart.overrideIndicator({ name: FX_LINE, extendData: ext });
    else chart.createIndicator({ name: FX_LINE, paneId: CANDLE_PANE, extendData: ext }, true);

  }

  private refreshGaps(onlyIfShown: boolean): void {
    const chart = this.chart;
    const input = this.input;
    if (!chart || !input) return;
    if (onlyIfShown && !input.spec.showGaps) return;
    chart.removeOverlay({ groupId: 'gaps' });
    if (!input.spec.showGaps) return;
    const list = chart.getDataList();
    for (const k of list) {
      if (((k.flags as number) & BarFlag.GapBefore) === 0) continue;
      chart.createOverlay({
        name: FX_GAP,
        groupId: 'gaps',
        lock: true,
        points: [{ timestamp: k.timestamp, value: k.close }],
        extendData: { color: input.theme.gap },
      });
    }
  }

  // ---------------------------------------------------------------- view

  /** Fit a time range into the plot (design/05 §5.1 "Range presets"). */
  showRange(range: TimeRange, animate = false): void {
    const chart = this.chart;
    const input = this.input;
    if (!chart || !input) return;
    const list = chart.getDataList();
    if (!list.length || this.initPending) {
      this.pendingRange = range;
      if (this.initPending) this.initMinTime = Math.min(this.initMinTime ?? range.from, range.from);
      return;
    }
    if (range.from < list[0].timestamp && this.hasOlder) {
      // Need older bars than loaded: reload with enough history, then show.
      this.generation++;
      this.initPending = true;
      this.pendingRange = range;
      this.initMinTime = range.from;
      chart.resetData();
      return;
    }
    const a = lowerBound(list, range.from);
    const b = Math.max(a, lowerBound(list, range.to + 1) - 1);
    const count = b - a + 1;
    const size = chart.getSize(CANDLE_PANE, 'main');
    const plotWidth = Math.max(50, (size?.width ?? this.el?.clientWidth ?? 800) - RIGHT_OFFSET_PX);
    const readable = input.spec.chartType === 'candle' ? CANDLE_MIN_READABLE_PX : LINE_MIN_SLOT_PX;
    const ideal = plotWidth / count;
    const space = Math.min(MAX_BAR_SPACE_PX, Math.max(readable, ideal));
    this.cb.onOverflow(ideal < readable ? { shown: Math.floor(plotWidth / readable), total: count } : null);
    const current = chart.getBarSpace().bar;
    if (Math.abs(current - space) > 1e-6) chart.setBarSpace(space);
    const scroll = (ms?: number) => (b >= list.length - 1 ? chart.scrollToRealTime(ms) : chart.scrollToDataIndex(b, ms));
    scroll(animate ? 250 : undefined);
    // Animations run on requestAnimationFrame, which stalls in background or hidden views; land anyway.
    if (animate) {
      setTimeout(() => {
        if (this.chart !== chart || chart.getDataList() !== list) return;
        const bars = visibleBars(chart);
        if (!bars || b < bars.first || b > bars.last) scroll();
      }, 400);
    }
  }

  private scheduleVisibleRange(): void {
    if (this.visibleTimer) clearTimeout(this.visibleTimer);
    this.visibleTimer = setTimeout(() => {
      const chart = this.chart;
      if (!chart) return;
      const list = chart.getDataList();
      if (!list.length) return;
      // The bars on screen: stats and "change vs. start of view" use the same base as the axes.
      const bars = visibleBars(chart);
      if (!bars) return;
      const from = list[bars.first].timestamp;
      const to = list[bars.last].timestamp;
      this.visible = { from, to };
      this.cb.onVisibleRange(this.visible);
    }, 120);
  }

  /**
   * Show the crosshair at the bar containing `time`, for a linked window (design/09 §2.3); null
   * hides it. Reported with `linked`, so it isn't passed on again.
   */
  linkCrosshair(time: number | null): void {
    const chart = this.chart;
    if (!chart) return;
    const list = chart.getDataList();
    let i = time === null ? -1 : lowerBound(list, time + 1) - 1;
    // Past this chart's last bar (by more than a bar): nothing of it covers that time.
    if (i === list.length - 1 && i > 0 && time !== null && time - list[i].timestamp > list[i].timestamp - list[i - 1].timestamp) i = -1;
    if (i < 0) {
      chart.executeAction('onCrosshairChange', {});
      this.cb.onHover(null, true);
      return;
    }
    const x = (chart.convertToPixel({ dataIndex: i }, { paneId: CANDLE_PANE }) as { x?: number }).x;
    chart.executeAction('onCrosshairChange', { x, paneId: CANDLE_PANE });
    this.cb.onHover(this.toHover(list, i, list[i]), true);
  }

  scrollToLatest(): void {
    this.chart?.scrollToRealTime(250);
  }

  zoom(scale: number): void {
    this.chart?.zoomAtCoordinate(scale, undefined, 150);
  }

  scrollBars(bars: number): void {
    const chart = this.chart;
    if (chart) chart.scrollByDistance(bars * chart.getBarSpace().bar, 120);
  }

  startMeasure(): void {
    const input = this.input;
    if (!this.chart || !input) return;
    this.chart.removeOverlay({ groupId: 'measure' });
    this.chart.createOverlay({
      name: FX_MEASURE,
      groupId: 'measure',
      extendData: { fill: input.theme.accentSoft, text: input.theme.text, up: input.theme.up, down: input.theme.down, precision: input.meta.precision, scale: input.theme.scale },
    });
  }

  clearMeasure(): void {
    this.chart?.removeOverlay({ groupId: 'measure' });
  }

  snapshot(): string | null {
    if (!this.chart || !this.input) return null;
    return this.chart.getConvertPictureUrl(true, 'png', this.input.theme.bg);
  }

  // ---------------------------------------------------------------- formatting

  private formatDate(timestamp: number, template: string, type: string): string {
    const input = this.input;
    if (!input) return new Date(timestamp).toISOString().slice(0, 10);
    const { meta, spec, dspec } = input;
    const daily = intervalMs(dspec.interval) >= 86_400_000 - 1;
    if (type === 'xAxis') {
      if (template === 'YYYY') return formatBarTime(timestamp, meta, dspec.interval, spec.displayZone, 'axis-year');
      if (template === 'YYYY-MM') return formatBarTime(timestamp, meta, dspec.interval, spec.displayZone, 'axis-month');
      if (template === 'MM-DD' || daily) return formatBarTime(timestamp, meta, dspec.interval, spec.displayZone, 'axis-day');
      return formatBarTime(timestamp, meta, dspec.interval, spec.displayZone, 'axis-time');
    }
    return formatBarTime(timestamp, meta, dspec.interval, spec.displayZone, 'long');
  }
}
