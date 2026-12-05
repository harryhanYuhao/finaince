// Saved chart-tool workspaces (design/08 §1, format v2 in design/09 §9): format, validation,
// upgrades and data references.

import type { DataOrigin, Interval } from './types';
import {
  DEFAULT_CANDLE,
  DEFAULT_LINE,
  DEFAULT_PANE_SCALE,
  newId,
  newPriceSeries,
  newWindow,
  priceSeriesOf,
  type AnnotationSpec,
  type DataRef,
  type LayoutNode,
  type LinkGroup,
  type PaneScale,
  type PaneSpec,
  type PriceSeries,
  type RangePreset,
  type SeriesSpec,
  type WindowSpec,
} from './spec';
import { PRESETS, normaliseSpecV1, parseDataRef, parseTimeFrame, windowFromV1 } from './legacy';

export { newId, parseDataRef };

export const WORKSPACE_FORMAT = 'finaince.workspace';
export const WORKSPACE_VERSION = 2;

export interface WorkspaceDoc {
  format: typeof WORKSPACE_FORMAT;
  version: 2;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  layout: LayoutNode;
  windows: WindowSpec[];
  activeWindowId: string;
  links: LinkGroup[];
}

export function newWorkspace(name = 'Untitled workspace', window: WindowSpec = newWindow(), now = Date.now()): WorkspaceDoc {
  return {
    format: WORKSPACE_FORMAT,
    version: WORKSPACE_VERSION,
    id: newId('w'),
    name,
    createdAt: now,
    updatedAt: now,
    layout: { kind: 'window', windowId: window.id },
    windows: [window],
    activeWindowId: window.id,
    links: [],
  };
}

/** Data references of every price series, in window order. */
export function docData(doc: Pick<WorkspaceDoc, 'windows'>): DataRef[] {
  return doc.windows.flatMap((w) => priceSeriesOf(w).flatMap((s) => (s.data ? [s.data] : [])));
}

// ------------------------------------------------------------------------------ validation

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 500): v is string => typeof v === 'string' && v.length <= max;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const oneOf = <T extends string>(v: unknown, vals: readonly T[], fallback: T): T => (vals.includes(v as T) ? (v as T) : fallback);
const id = (v: unknown, prefix: string): string => (str(v, 100) && v ? v : newId(prefix));

const INTERVAL_UNITS = ['second', 'minute', 'hour', 'day', 'week', 'month', 'year'];

function parseInterval(v: unknown): WindowSpec['interval'] {
  if (v === 'base' || v === 'auto') return v;
  if (isObj(v) && INTERVAL_UNITS.includes(v.unit as string) && num(v.count) && v.count >= 1) return { unit: v.unit as Interval['unit'], count: Math.floor(v.count) };
  return 'base';
}

function parseScale(v: unknown, fallback: PaneScale): PaneScale {
  if (!isObj(v)) return fallback;
  return { mode: oneOf(v.mode, ['auto', 'price', 'percent', 'indexed100'] as const, fallback.mode), log: bool(v.log, false) };
}

function parsePrice(v: Obj): PriceSeries {
  return newPriceSeries({
    id: id(v.id, 's'),
    data: parseDataRef(v.data),
    datasetId: str(v.datasetId, 100) ? v.datasetId : null,
    display: oneOf(v.display, ['candle', 'line'] as const, 'candle'),
    candle: { ...DEFAULT_CANDLE, ...(isObj(v.candle) ? v.candle : {}) },
    line: { ...DEFAULT_LINE, ...(isObj(v.line) ? v.line : {}) },
    color: str(v.color, 50) ? v.color : 'accent.1',
  });
}

function parseAnnotation(v: unknown): AnnotationSpec | null {
  if (!isObj(v) || !str(v.paneId, 100) || !Array.isArray(v.points)) return null;
  const tools = ['segment', 'ray', 'hline', 'vline', 'channel', 'fib', 'text', 'note'] as const;
  if (!tools.includes(v.tool as (typeof tools)[number])) return null;
  const points = v.points.filter((p): p is { time: number; value: number } => isObj(p) && num(p.time) && num(p.value));
  const style = isObj(v.style) ? v.style : {};
  return {
    id: id(v.id, 'a'),
    tool: v.tool as AnnotationSpec['tool'],
    paneId: v.paneId,
    seriesId: str(v.seriesId, 100) ? v.seriesId : null,
    points: points.map((p) => ({ time: p.time, value: p.value })),
    style: {
      color: str(style.color, 50) ? style.color : 'accent.1',
      width: ([1, 2, 3, 4] as const).find((w) => w === style.width) ?? 1,
      dash: oneOf(style.dash, ['solid', 'dash', 'dot'] as const, 'solid'),
    },
    ...(str(v.text, 2000) ? { text: v.text } : {}),
    locked: bool(v.locked, false),
  };
}

/** A v2 window: bad values get defaults; volume series must follow a price series; empty panes go. */
export function normaliseWindow(raw: unknown): WindowSpec {
  const v = isObj(raw) ? raw : {};
  const base = newWindow({ id: id(v.id, 'win') });
  const panes: PaneSpec[] = (Array.isArray(v.panes) ? v.panes : []).filter(isObj).map((p) => ({
    id: id(p.id, 'p'),
    height: num(p.height) && p.height > 0 ? p.height : 0.2,
    collapsed: bool(p.collapsed, false),
    scale: parseScale(p.scale, DEFAULT_PANE_SCALE),
    series: (Array.isArray(p.series) ? p.series : []).filter(isObj).flatMap((s): SeriesSpec[] => {
      if (s.kind === 'price') return [parsePrice(s)];
      if (s.kind === 'volume' && str(s.follows, 100)) return [{ kind: 'volume', id: id(s.id, 's'), follows: s.follows, log: bool(s.log, false) }];
      return [];
    }),
  }));
  const priceIds = new Set(panes.flatMap((p) => p.series.filter((s) => s.kind === 'price').map((s) => s.id)));
  for (const p of panes) p.series = p.series.filter((s) => s.kind === 'price' || priceIds.has(s.follows));
  const kept = panes.filter((p) => p.series.length > 0);
  const w: WindowSpec = {
    id: base.id,
    timeFrame: v.timeFrame === undefined ? base.timeFrame : parseTimeFrame(v.timeFrame),
    interval: parseInterval(v.interval),
    alignment: oneOf(v.alignment, ['calendar', 'rollingFirst', 'rollingLast'] as const, base.alignment),
    displayZone: oneOf(v.displayZone, ['exchange', 'local', 'utc'] as const, base.displayZone),
    showGaps: bool(v.showGaps, base.showGaps),
    grid: bool(v.grid, base.grid),
    panes: kept.length ? kept : base.panes,
    annotations: (Array.isArray(v.annotations) ? v.annotations : []).flatMap((a) => parseAnnotation(a) ?? []),
  };
  // Drawings must be in a pane of this window.
  w.annotations = w.annotations.filter((an) => w.panes.some((p) => p.id === an.paneId));
  // Kept panes always hold a price series (volume needs one to follow), so every window has an
  // anchor for its time axis (design/09 §5.2); a window with nothing valid gets the defaults.
  return w;
}

function parseLayout(v: unknown, windowIds: string[]): LayoutNode {
  const seen = new Set<string>();
  const walk = (n: unknown, depth: number): LayoutNode | null => {
    if (!isObj(n) || depth > 8) return null;
    if (n.kind === 'window') {
      if (!str(n.windowId, 100) || !windowIds.includes(n.windowId) || seen.has(n.windowId)) return null;
      seen.add(n.windowId);
      return { kind: 'window', windowId: n.windowId };
    }
    if (n.kind === 'split' && Array.isArray(n.children) && n.children.length >= 2) {
      const children = n.children.map((c) => walk(c, depth + 1));
      if (children.some((c) => c === null)) return null;
      const sizes = Array.isArray(n.sizes) && n.sizes.length === children.length && n.sizes.every((x) => num(x) && x > 0) ? (n.sizes as number[]) : children.map(() => 1);
      const total = sizes.reduce((a, b) => a + b, 0);
      return { kind: 'split', dir: n.dir === 'column' ? 'column' : 'row', sizes: sizes.map((x) => x / total), children: children as LayoutNode[] };
    }
    return null;
  };
  const tree = walk(v, 0);
  if (tree && seen.size === windowIds.length) return tree;
  return defaultLayout(windowIds);
}

/** Windows side by side, in order. */
export function defaultLayout(windowIds: string[]): LayoutNode {
  if (windowIds.length === 1) return { kind: 'window', windowId: windowIds[0] };
  return { kind: 'split', dir: 'row', sizes: windowIds.map(() => 1 / windowIds.length), children: windowIds.map((windowId) => ({ kind: 'window', windowId })) };
}

function parseLinks(v: unknown, windowIds: string[]): LinkGroup[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isObj).flatMap((g): LinkGroup[] => {
    const members = (Array.isArray(g.windowIds) ? g.windowIds : []).filter((w): w is string => str(w, 100) && windowIds.includes(w));
    if (members.length < 2) return [];
    return [{ id: id(g.id, 'l'), color: str(g.color, 50) ? g.color : 'accent.2', crosshair: bool(g.crosshair, true), timeRange: bool(g.timeRange, true), windowIds: members }];
  });
}

export type ParseResult = { ok: true; doc: WorkspaceDoc; upgraded: boolean } | { ok: false; reason: string };

/**
 * Validate a stored or imported workspace and upgrade older shapes (design/08 §1.3, 09 §9.1).
 * Accepts a v2 or v1 workspace document, or the pre-workspace `{ state: { spec } }` / bare v1 spec.
 */
export function parseWorkspace(input: unknown, now = Date.now()): ParseResult {
  if (!isObj(input)) return { ok: false, reason: 'This is not a FinAInce workspace file.' };
  if (input.format !== WORKSPACE_FORMAT) {
    // Pre-workspace localStorage value, or a bare chart spec.
    const legacy = isObj(input.state) && isObj(input.state.spec) ? input.state.spec : input.version === 1 && 'chartType' in input ? input : null;
    if (!legacy) return { ok: false, reason: 'This is not a FinAInce workspace file.' };
    return { ok: true, doc: newWorkspace('Untitled workspace', windowFromV1(normaliseSpecV1(legacy)), now), upgraded: true };
  }
  if (!num(input.version) || input.version > WORKSPACE_VERSION) {
    return { ok: false, reason: `This workspace was saved by a newer version of FinAInce (format ${String(input.version)}). Update the app to open it.` };
  }
  const upgraded = input.version < 2;
  // v1: one window per chart, keeping the chart ids.
  const windows: WindowSpec[] = upgraded
    ? (Array.isArray(input.charts) ? input.charts : []).filter(isObj).map((c) => windowFromV1(normaliseSpecV1(c.spec), str(c.id, 100) && c.id ? c.id : undefined))
    : (Array.isArray(input.windows) ? input.windows : []).map(normaliseWindow);
  const seen = new Set<string>();
  for (const w of windows) {
    if (seen.has(w.id)) w.id = newId('win');
    seen.add(w.id);
  }
  if (windows.length === 0) windows.push(newWindow());
  const ids = windows.map((w) => w.id);
  const active = upgraded ? input.activeChartId : input.activeWindowId;
  const doc: WorkspaceDoc = {
    format: WORKSPACE_FORMAT,
    version: WORKSPACE_VERSION,
    id: str(input.id, 100) && input.id ? input.id : newId('w'),
    name: str(input.name, 200) && input.name.trim() ? input.name.trim() : 'Untitled workspace',
    createdAt: num(input.createdAt) ? input.createdAt : now,
    updatedAt: num(input.updatedAt) ? input.updatedAt : now,
    layout: upgraded ? defaultLayout(ids) : parseLayout(input.layout, ids),
    windows,
    activeWindowId: ids.includes(active as string) ? (active as string) : ids[0],
    links: upgraded ? [] : parseLinks(input.links, ids),
  };
  return { ok: true, doc, upgraded };
}

// --------------------------------------------------------------------------- data references

/** The reference to save for a dataset that was just loaded. */
export function refFromOrigin(origin: DataOrigin, datasetId: string): DataRef | null {
  switch (origin.kind) {
    case 'file':
      return { kind: 'local', datasetId, label: origin.name };
    case 'url':
    case 'sample':
      return { kind: 'sample', sample: 'us500' };
    case 'massive':
      return {
        kind: 'massive',
        ticker: origin.ticker,
        multiplier: origin.multiplier,
        timespan: origin.timespan as 'day',
        years: origin.years ?? 5,
      };
    case 'custom':
      return null;
  }
}

/** Same data, ignoring how much history was requested. */
export function sameData(a: DataRef | null, b: DataRef | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'local':
      return a.datasetId === (b as typeof a).datasetId;
    case 'sample':
      return true;
    case 'massive': {
      const m = b as typeof a;
      return a.ticker === m.ticker && a.multiplier === m.multiplier && a.timespan === m.timespan;
    }
    case 'custom': {
      const c = b as typeof a;
      return a.endpoint === c.endpoint && a.symbol === c.symbol;
    }
  }
}

export function dataLabel(ref: DataRef | null): string {
  if (!ref) return 'No data';
  switch (ref.kind) {
    case 'local':
      return ref.label;
    case 'sample':
      return 'US 500 sample';
    case 'massive':
      return `${ref.ticker} · Massive`;
    case 'custom':
      return `${ref.symbol} · custom API`;
  }
}

// ----------------------------------------------------------------------------------- hand-off

/** A request from another page to open data in the chart tool (design/08 §1.4). */
export interface Handoff {
  data: DataRef;
  range?: RangePreset;
  chartType?: 'candle' | 'line';
  name?: string;
}

export const HANDOFF_KEY = 'finaince.handoff';
export const HANDOFF_TTL_MS = 60_000;

export function encodeHandoff(h: Handoff, now = Date.now()): string {
  return JSON.stringify({ ...h, at: now });
}

/** Parse a stored hand-off; stale or malformed ones are ignored. */
export function decodeHandoff(raw: string | null, now = Date.now()): Handoff | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Obj;
    if (!num(v.at) || now - v.at > HANDOFF_TTL_MS || now < v.at - 5000) return null;
    const data = parseDataRef(v.data);
    if (!data) return null;
    return {
      data,
      range: PRESETS.includes(v.range as RangePreset) ? (v.range as RangePreset) : undefined,
      chartType: v.chartType === 'line' || v.chartType === 'candle' ? v.chartType : undefined,
      name: str(v.name, 200) ? v.name : undefined,
    };
  } catch {
    return null;
  }
}
