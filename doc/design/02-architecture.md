# 02 — System Architecture

## 1. Guiding constraints

From the README:

- **Frontend only, light statistics only.** Heavy analysis and data fetching belong to a separate program. FinAInce must still stay responsive on large files, so CPU work happens in a Web Worker.
- **Friendly but rigorous.** Every transform the user applies (resampling, smoothing, rounding) must be explicit, reversible, and labelled on the chart. The raw data is never silently changed.
- **Built to grow.** Annotations, compositions (multi-series, multi-pane), custom statistics and PDF export are planned. Stage 1 must leave clean seams for them.

## 2. Layered architecture

```
┌──────────────────────────────────────────────────────────────────────────┐
│  NEXT.JS SHELL (Server Components)        src/app                         │
│  layout, fonts, metadata, credits page · <WorkspaceLoader/> (ssr:false)   │
├──────────────────────────────────────────────────────────────────────────┤
│  WORKSPACE UI  (Client Components, React)  src/features/*                 │
│  Workspace layout · Toolbar · Settings panels · Legend · Data dialog      │
│  reads/writes ─────────────────────────────┐                             │
├────────────────────────────────────────────┼─────────────────────────────┤
│  STATE  (Zustand stores)                    ▼            src/state         │
│  datasetsStore   workspaceStore (ChartSpec)   uiStore   prefsStore        │
├──────────────┬──────────────────────────────┬────────────────────────────┤
│  PIPELINE    │  derive: ChartSpec + Dataset  │  → RenderPage (paged)      │
│  src/pipeline│  (memoised, runs in worker)   │                            │
├──────────────┴──────────────────────────────┴────────────────────────────┤
│  CORE  (pure TypeScript, no DOM, no React)                  src/core      │
│  model/   BarSeries, Interval, Timezone, Precision                        │
│  ingest/  format adapters, schema detection, validation                   │
│  transforms/ resample, price-source, smoothing, auto sampling step        │
│  stats/   returns, change, range high/low, volatility (light)             │
│  indicators/ registry (SMA/EMA/… later)                                   │
├──────────────────────────────────────────────────────────────────────────┤
│  RENDER  (imperative)                                     src/render      │
│  ChartEngine interface ← KlcEngine adapter (KLineChart)                   │
│  DataLoader bridge (worker → getBars, older-page paging) · styles from      │
│  tokens · custom indicators (line/ghost renderers) · custom overlays      │
│  (gap marker, incomplete outline, measure) · crosshair events · picture   │
├──────────────────────────────────────────────────────────────────────────┤
│  WORKERS                                                   src/workers    │
│  data.worker.ts (Comlink): parse → normalise → resample → smooth → stats  │
├──────────────────────────────────────────────────────────────────────────┤
│  PLATFORM                                                  src/platform   │
│  IndexedDB cache · file access · export (PDF/PNG/CSV) · URL state          │
└──────────────────────────────────────────────────────────────────────────┘
```

**Dependency rule:** arrows point downward only. `core` imports nothing from the other layers and has no browser globals, so it can run in a worker, in Vitest under Node, or be shared later with the data program. `render` never imports React. React components never call KLineChart directly. Only `render/klc/` imports `klinecharts`.

**Server/client boundary:** everything below the Next.js shell is client-only and is loaded through one `next/dynamic(..., { ssr: false })` boundary. Server Components never import from `features/`, `state/`, `render/` or `workers/`. An ESLint `no-restricted-imports` rule in `src/app/**` enforces this.

## 3. Data flow

```
 File drop / URL / (later) data-service feed
        │
        ▼
 [worker] ingest: sniff → pick adapter → parse → validate → normalise
        │                                   └─► IngestReport (warnings, gaps, precision)
        ▼
 Dataset { meta, base: BarSeries (columnar typed arrays) }  ──► IndexedDB cache
        │
 ChartSpec (user settings: chart type, interval, range, smoothing, style)
        │
        ▼
 [main] ChartEngine.apply(spec) ── setSymbol / setPeriod / setStyles / overrideYAxis / overrideIndicator ──► KLineChart
        │
        │  KLineChart pulls data: DataLoader.getBars({ type: 'init' | 'forward', timestamp, period })  (v10: forward = older)
        ▼
 [worker] pipeline.derive(dataset, derivationSpec, page) ───── memoised by (datasetId, specHash)
        │  1. resample to the target interval (candles) or sampling step (line)
        │  2. price source (close / HL2 / HLC3 / OHLC4) for line charts
        │  3. smoothing (computed on the full series, so page edges have no warm-up artefacts)
        │  4. slice the requested page (newest first; older pages on demand)
        ▼
 RenderPage { time, o/h/l/c, volume, line, smooth, flags, hasOlder }  (Transferable ArrayBuffers)
        │
        ▼
 [main] toKLineData(page) ──► callback(data, { forward: hasOlder }) ──► KLineChart draws
        │
        │  pan / zoom / crosshair stay inside KLineChart; visible-range changes ─► worker.statsFor(range)
        │
        ▼
 user interaction (crosshair, zoom, range buttons) ─► uiStore / workspaceStore ─► loop
```

Three update paths with different costs:

| Path | Trigger | Work |
|---|---|---|
| **Re-derive** | Interval, smoothing, price source, dataset change | Engine calls `setPeriod` (interval) or `resetData` (other derivation changes); KLineChart asks the DataLoader again; the worker serves the new derived page, keeping the anchor timestamp in view |
| **Re-style / re-view** | Colours, visible range, scale mode | Main thread only: `setStyles`, y-axis override, `setBarSpace` + `scrollToTimestamp` for range presets; no worker round trip |
| **Pan / zoom** | User drags or scrolls the chart | Entirely inside KLineChart; no React work. The worker is asked only when the user reaches the oldest loaded bar (`forward` page, KLineChart v10 naming). The engine listens to `onVisibleRangeChange` (debounced) to update `ChartSpec.view` and the range stats |

Hover moves never go through React state per frame: the engine publishes the hovered bar to a small event emitter that the Legend subscribes to and throttles with `requestAnimationFrame`.

## 4. Source tree

As of 2026-12-08 (the stage-1 plan had a few more files; see [spike-notes](spike-notes.md) for what changed).

```
finaince/
├─ doc/design/                    ← these documents
├─ data/                          ← sample datasets
├─ public/samples/                US 500 weekly sample (fetched client-side)
├─ src/
│  ├─ app/                        NEXT.JS APP ROUTER
│  │  ├─ (site)/                  home, about, learn, search, credits (Server Components)
│  │  ├─ chart/page.tsx           the chart tool → WorkspaceLoader ('use client', ssr: false)
│  │  └─ api/massive/             route handler proxying Massive
│  ├─ features/                   CLIENT ONLY
│  │  ├─ workspace/               Workspace, LayoutView (windows), ChartWindow, ChartHost (one engine),
│  │  │                           window context and hooks, windowActions, LayoutMenu, shortcuts
│  │  ├─ workspaces/              saved workspaces: open, autosave, export/import, menu
│  │  ├─ toolbar/                 top bar, headline, RangeBar (time frame, chart type, interval)
│  │  ├─ legend/                  legend chips and values, stats strip
│  │  ├─ compare/                 + Compare, series chips, compare actions
│  │  ├─ drawing/                 drawing toolbar, text dialog, drawing actions
│  │  ├─ settings/, data-import/, export/, messages/
│  ├─ components/ui/              design-system primitives (Button, Segmented, Popover, Dialog…)
│  ├─ state/                      Zustand stores (§5)
│  ├─ pipeline/                   derive() with memo cache, compare alignment, paging; resolve()
│  ├─ core/                       PURE TS (no DOM, no React, no Next)
│  │  ├─ model/                   types, spec (windows/panes/series/drawings), layout, workspace
│  │  │                           format and upgrade (workspace, legacy), validation of stored settings
│  │  ├─ time/, ingest/, transforms/, stats/
│  ├─ render/
│  │  ├─ events.ts, format.ts, theme.ts
│  │  └─ klc/                     the only folder that imports 'klinecharts'
│  │     ├─ KlcEngine.ts          one chart window: data loading, panes, compare, drawings, links
│  │     ├─ register.ts           custom indicators (FX_LINE, FX_COMPARE, FX_SERIES), overlays
│  │     │                        (gap, measure, fxText) and y-axes (fxPercent, indexed100)
│  │     ├─ rebase.ts, onScreen.ts  bars on screen and re-basing (type-only imports; unit-tested)
│  │     ├─ styles.ts, miniChart.ts
│  ├─ workers/                    data.worker.ts (Comlink), its API and client
│  ├─ platform/                   IndexedDB dataset and workspace stores, export
│  ├─ sources/, server/, site/    data sources, server-side Massive client, site components
├─ tests/                         Vitest unit and property tests (fast-check)
└─ vitest.config.ts, next.config.ts, package.json
```

## 5. State stores

| Store | Contents | Persisted |
|---|---|---|
| `datasets` | `Record<DatasetId, DatasetMeta>` plus load status. Bars live in the worker and IndexedDB, not in React state | Datasets in IndexedDB |
| `workspace` | The open workspace's windows, layout and links ([10 §1](10-how-charts-work.md)) with one undo history; its name and id | As workspace documents in IndexedDB (autosave), and as `.finaince.json` on export |
| `windows` | Per window and not saved: visible range, stats, last bar, loading, measuring, compare issues, size, drawings hidden; the active and maximised window | No |
| `drawing` | Armed drawing tool, selected drawing, text being edited | No |
| `ui`, `messages` | Dialogs and panels; notifications | No |
| `prefs` | Theme, interface size, up/down colours, last style per drawing tool, magnet | localStorage |

**Undo/redo** covers every change to the workspace model: settings, series, panes, layout, links and drawings. Each step is a snapshot (immer structural sharing keeps them cheap); 100 steps are kept and rapid changes in one group (slider and divider drags) form one step.

## 6. Worker boundary

```ts
// src/workers/api.ts (Comlink-exposed)
interface DataWorkerApi {
  ingest(req: IngestRequest): Promise<IngestResult>;          // parse, validate, cache in IndexedDB
  restore(id: string): Promise<DatasetMeta | null>;           // load a cached dataset into memory
  listCached(): Promise<DatasetMeta[]>;
  remove(id: string): Promise<void>;
  page(spec: DerivationSpec, endBefore: number | null, maxBars: number, compare?: DerivationSpec[]): Promise<RenderPage>;
  rangeInfo(spec: DerivationSpec, from: number, to: number): Promise<RangeInfo>;
  stats(spec: DerivationSpec, from: number, to: number): Promise<RangeStats | null>;
  exportCsv(spec: DerivationSpec): Promise<string>;
  overview(spec: DerivationSpec, buckets: number): Promise<Overview>;
}
```

- The worker owns the canonical `BarSeries` of each loaded dataset, so they are not copied back and forth.
- `endBefore: null` means "the newest page" (KLineChart's `init` load); KLineChart v10's `forward` asks for older data and maps to `endBefore: oldestLoadedTimestamp`. Up to 20k bars in the first page, then 5k per page.
- `page` also returns, for each `compare` derivation, that series' values at the page's bars (NaN where it has none): see [10 §4.1](10-how-charts-work.md).
- Derived series are memoised in the worker (LRU of 16, keyed by `derivationKey`), as are compare lookups, which makes switching intervals and windows on the same data instant.
- The engine discards pages from a superseded load (generation counter), so dragging a smoothing slider never shows stale data.

## 7. Error handling

| Failure | Behaviour |
|---|---|
| Unparseable file | Import dialog shows the reason and the first offending line; nothing is loaded |
| Parseable but suspicious (OHLC inconsistent, duplicate timestamps, gaps) | Loaded; warnings listed in the IngestReport; affected bars marked on the chart when "Show data issues" is on |
| Transform impossible (for example candle interval finer than the source data) | The option is disabled in the UI with a tooltip explaining why; the pipeline also rejects it defensively |
| Worker crash | Error boundary toast, worker restarted, datasets reloaded from IndexedDB |

## 8. Extension seams for later stages

> Annotations, compare mode and multi-chart layouts are built (2026-12-08): see [10](10-how-charts-work.md). The table below is the stage-1 plan.

| Planned feature (README) | Seam provided in stage 1 |
|---|---|
| Annotations | `ChartSpec.annotations[]` (empty in stage 1). Stage 3 uses KLineChart overlays (built-in drawing tools plus our own via `registerOverlay`) with our own toolbar. Annotations are stored in **data coordinates** (timestamp, price) in our spec format and mapped to and from `createOverlay` / `getOverlays`, so saved layouts don't depend on the library's schema |
| Compositions | `ChartSpec.panes[].series[]` is already a list. Compare mode = another series bound to a different dataset on a percent scale. Extra panes (indicators) are native KLineChart panes sharing the time axis and crosshair. Multi-chart layouts (2×2) are several instances synced through `onVisibleRangeChange` / `onCrosshairChange` + `scrollToTimestamp` / `executeAction` |
| Predefined/custom statistics | `core/stats` + `core/indicators` registry with a `{ id, params schema, compute, outputs }` contract; outputs are extra fields on the RenderPage, drawn by a KLineChart indicator |
| PDF export | `ChartEngine.snapshot()` (`getConvertPictureUrl`) + `platform/export/pdf.ts`; spec + stats give the vector text parts |
| Server features (data proxy, shared reports, accounts) | `src/app/api/*` route handlers and new routes; no client code changes, because the data adapter interface already abstracts the source |
| Live data from the data program | `core/ingest` adapter interface; a `StreamSource` can append bars to a dataset and mark the last one incomplete, which the model already supports |
