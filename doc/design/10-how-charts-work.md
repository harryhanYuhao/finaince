# 10 — How the chart tool works: windows, panes, compared series and drawings

Status: **As built**, 2026-12-08 (design/09 steps 9.1–9.7). [09](09-windows-panes-series.md) is the design and the reasons behind it; this document describes what the code does now. Where the two differ, this one is right.

## 1. The model

Everything on screen is drawn from a saved, serialisable model (`src/core/model/spec.ts`, saved as workspace format v2, [09 §9](09-windows-panes-series.md)):

```
Workspace                       layout (split tree) · windows[] · links[]        ← one undo history
└─ Window                       time frame · interval · alignment · zone · gaps · grid
   ├─ Pane[]                    height share · scale { mode, log } · series[]
   │  └─ Series                 price { data, datasetId, display, candle, line, colour }
   │                            volume { follows: price series id, log }
   └─ Annotation[]              tool · pane · series · points [{ time, value }] · style · text · locked
```

| Term | Meaning |
|---|---|
| **Anchor** | The first price series of the first pane that has one (`anchorOf`). It drives the window's time axis (§4.1). Every window has one |
| **Compared series** | Any other price series in the window (`compareSeriesOf`) |
| **Data reference** vs **binding** | `data` says where the bars come from (a file on this device, the sample, Massive) and is saved. `datasetId` is the dataset currently loaded for it; it is re-resolved when a workspace opens and removed from exported files |

Edits go through `useWorkspace.update` (or the helpers `updateWindow` / `updateAnchor`), which apply an immer recipe to the whole workspace and push one undo step. Changes tagged with the same group within 700 ms (slider drags, divider drags) form one step; the history keeps 100 steps. Binding data (`bind`, `unbindDataset`) changes the model without an undo step, and applies to the undo history too.

State that is not saved lives in separate stores:

| Store | Contents |
|---|---|
| `state/workspace.ts` | The model above, its undo history, the open workspace's name and id |
| `state/windows.ts` | Per window: visible range, range stats, last bar, loading, overflow note, resolved derivation, measuring, compare issues, on-screen size, drawings hidden. Also the **active** window and the maximised one. Crosshair values go through one small emitter per window (`hoverBus`), not the store |
| `state/drawing.ts` | The armed drawing tool, the selected drawing, the text being edited |
| `state/prefs.ts` | Persisted preferences, incl. the last style per drawing tool and the magnet |
| `state/datasets.ts`, `state/ui.ts`, `state/messages.ts` | Loaded dataset metadata; dialogs and panels; notifications |

Components inside a window get its id from `WindowProvider` (`features/workspace/window.tsx`); components outside any window (headline, stats strip, top bar, settings panel, shortcuts, export) act on the active window. Pointing into a window makes it active, so the settings panel and keyboard shortcuts follow the window last used.

## 2. Windows

- **Layout.** `layout` is a split tree of rows and columns with a size share per child (`core/model/layout.ts`). Splitting a window replaces it with a two-way split, or joins the parent split when it goes in the same direction, so three side-by-side windows are one row of thirds. Closing gives the space back to the siblings and collapses one-child splits. Up to 4 windows; a split is refused when either half would be smaller than 320 × 200 px.
- **Drawing the layout.** `LayoutView` computes a rectangle for every window from the tree and positions all windows **flat**, keyed by window id. Re-arranging only changes their positions, so a window's chart is never remounted (which would reload its data and lose its view). Dividers are drawn on the split boundaries and write new sizes on drag. On screens under 768 px one window shows at a time, with tabs; maximise shows one window without changing the saved layout.
- **New windows** are copies of the active one (`copyWindow`: new ids, everything else equal, drawings and volume links remapped) and join its crosshair link.
- **One engine per window.** Each window has its own `ChartHost` and `KlcEngine` (one KLineChart instance); engines are registered by window id (`features/workspace/engineRef.ts`). The data worker, and its cache of derived series, are shared.
- **Links.** `links` holds one group per kind. Crosshair: when a window reports a hover, the others in the group get `linkCrosshair(time)`, which places their crosshair on the bar containing that time (hidden before the first bar or more than a bar past the last) and updates their legend; those echoes are marked as linked and not passed on again. Time range: when a window's visible range changes, the others get `showRange(range)`; a window following a link ignores its own resulting change for 500 ms, so two windows can't keep moving each other.

## 3. Panes

- A window's panes map to KLineChart panes: the first pane is KLineChart's price pane (`candle_pane`), every other pane is created with the id `fx_<pane id>` (`applyPanes` in `render/klc/KlcEngine.ts`). Panes are created, removed and ordered to match the model; a pane whose content changes is rebuilt.
- A later pane holds **volume** (KLineChart's `VOL` indicator, linear or log axis), or a **price series moved there** (our `FX_SERIES` indicator: a line in that series' own units, which KLineChart scales). Volume never shares a pane with price series, and the first pane always keeps a price series (`moveSeries` refuses otherwise). A pane left empty is removed, with its drawings.
- **Heights** are saved as shares of the window. The engine turns them into pixels from the container height (not from KLineChart's pane sizes, which are laid out later after a resize) and re-applies them when the window resizes. A divider drag fires `onPaneDrag` on every mouse move; the engine waits until it has settled for 250 ms, then saves all heights as one undo step. Panes are at least 40 px.

## 4. Compared series

Add one with **+ Compare** in the legend (data on this device, the sample, or a file). Up to 5 per window, each in its own colour (`accent.2`–`accent.6`).

### 4.1 One time axis

KLineChart draws from one data stream, and its time axis comes from it. That stream is the **anchor**; compared series are extra values carried on each of its bars.

1. **One interval.** `resolveWindow` (`pipeline/resolve.ts`) takes the anchor's interval (fixed, the data's own, or *Auto* from the width) and raises it to a compared series' source interval when that series can't be built finer (daily anchor, weekly series → weekly). Series that can't be built at the result are left out. The interval menu only offers intervals every series can use.
2. **Matching bars** (`alignCompare` in `pipeline/derive.ts`, in the worker). Each compared series is resampled to the window interval with calendar buckets, then matched to the anchor's bars by bucket key: the calendar bucket of the **trading date in each series' own session** for daily and longer intervals, the absolute time bucket for intraday ones. A series with no bar there has **no value** (NaN); a value at a time the anchor has no bar is left out. Nothing is filled in. The value used is the series' smoothed line, else its line, else its close.
3. **Paging.** `worker.page(anchorSpec, endBefore, maxBars, compareSpecs)` returns the anchor's bars plus one column per compared series; the engine puts them on each bar as `KLineData.cmp`. Adding or removing a series, or changing one, reloads the pages and keeps the dates in view.

### 4.2 Percent axis and re-basing

- With compared series in the first pane, its scale is **percent from the first bar on screen**, or Indexed to 100 if chosen; linear and log return when nothing is compared there (`chartView`).
- "First bar on screen" is the first bar whose **centre** is on screen (`visibleBars` in `render/klc/rebase.ts`). KLineChart's `getVisibleRange().from` includes off-screen bars, and even `realFrom` counts a bar cut in half at the edge (spike-notes 9.4). The same rule gives the range for the stats strip and the dates kept when data reloads, so the axis, the headline change and the stats agree and the view doesn't drift.
- The percent and indexed axes (`fxPercent`, `indexed100` in `register.ts`) keep values in the **anchor's price units** and only relabel them: `label = (price / anchorBase − 1) × 100`. KLineChart therefore still draws the candles normally.
- The `FX_COMPARE` indicator draws each compared series at `anchorBase × value / seriesBase`, where `seriesBase` is that series' first value on screen (a series that starts later in the view uses its own first value). All lines start at the first candle. The axis range is widened to cover these lines.
- **Values ≤ 0 in view** make percent change undefined: that series isn't drawn, its chip says so, and a note offers to move it to its own pane (`FX_SERIES`, own units).
- The legend's chips show each series' value and % at the hovered or last bar (computed in the engine with the same bases); only series in the first pane get a %.

### 4.3 Loading

A compared series keeps its own data reference. Opening a workspace loads the active window's anchor first (its problems show in the chart area), then every other series of every window; one that can't be loaded shows "not loaded" and the chart keeps working. Removing a dataset from this device unbinds every series that used it.

## 5. Drawings

### 5.1 Drawing

- The toolbar on the left of the canvas (`features/drawing/DrawingToolbar.tsx`) is shared by all windows. Picking a tool **arms it in every window** (`chooseTool`); KLineChart's own drawing interaction takes the clicks, and the first window clicked gets the drawing in the pane clicked. The other windows are then disarmed. One drawing per pick; Esc disarms.
- Tools and the KLineChart overlays behind them: segment `segment`, ray `rayLine`, horizontal `horizontalStraightLine`, vertical `verticalStraightLine`, price channel `priceChannelLine`, Fibonacci `fibonacciLine`, text and note `fxText` (ours: a label, or a label on a coloured box). Measure keeps its own overlay.
- When a drawing is finished the engine reports its pane and points; the temporary overlay is removed and the drawing is added to the window's model (`addAnnotation`). Text and note first ask for their text in a dialog; empty text adds nothing.

### 5.2 Stored values

- Points are `{ time, value }`. In the price pane `value` is the **anchor's price**; because the percent and indexed axes only relabel price units (§4.2), a drawing stays on the same price when the scale changes and needs no conversion. In a series' own pane, values are in that series' units.
- A drawing is anchored to the first price series of its pane (`seriesId`); vertical lines to none. It moves with that series to another pane, and is removed when the series or its pane is removed.
- Not supported yet: a drawing tied to a compared series in the price pane (it would have to move with that series' re-basing; new drawings there are tied to the anchor).

### 5.3 Showing, editing and deleting

- `applyAnnotations` keeps one KLineChart overlay per drawing, with the drawing's id. If only the points differ from what is shown (after a drag, or an undo of one) the overlay is moved; anything else (style, text, lock, hidden) recreates it. Rebuilding a pane recreates its drawings.
- Dragging a drawing saves its new points (`onPressedMoveEnd`, one undo step). Selecting one (KLineChart's selection) makes **Delete** remove it and the style button restyle it; the last style used per tool is kept in preferences. Double-clicking a text or note edits its text; clearing it removes it.
- Lock all and delete all act on the active window and are undo steps. Hide all is per window and not saved.

## 6. Reading the code

| Concern | Where |
|---|---|
| Model types, edits (`moveSeries`, `setVolume`, `addCompareSeries`, `addAnnotation`…), `chartView` | `core/model/spec.ts` |
| Layout tree, window copies, link groups | `core/model/layout.ts` |
| Format v2 parsing and upgrade from v1; validation of stored settings | `core/model/workspace.ts`, `legacy.ts`, `validate.ts` |
| One interval per window; derivation, matching, paging | `pipeline/resolve.ts`, `pipeline/derive.ts`, `workers/` |
| KLineChart: panes, compare, drawings, linked crosshair | `render/klc/KlcEngine.ts` |
| Custom indicators, overlays and axes | `render/klc/register.ts` |
| On-screen bars and re-basing | `render/klc/onScreen.ts`, `render/klc/rebase.ts` |
| Window layout UI, window header, actions | `features/workspace/LayoutView.tsx`, `ChartWindow.tsx`, `LayoutMenu.tsx`, `windowActions.ts` |
| Compare UI and actions | `features/compare/` |
| Drawing toolbar and actions | `features/drawing/` |

Tests: `layout.test.ts`, `windows.test.ts` (window actions and the store), `compare.test.ts`, `actions.test.ts` (drawing and compare actions with fake engines), `drawings.test.ts`, `rebase.test.ts`, `onScreen.test.ts`, `validate.test.ts`, and property tests in `properties.test.ts` and `validate.test.ts`. KLineChart itself only runs in a browser, so the engine is checked there (spike-notes).

## 7. Known limits

- The time axis is the anchor's: a compared series' bars on days the anchor has none are not shown ([09 §6.1](09-windows-panes-series.md)).
- Lines connect across missing values even when *show gaps* is on.
- Log scale isn't combined with re-based series.
- One link group per kind; several coloured groups are not built.
- Window headers leave out the overview strip and the "bars shown" note.
- Notes are one line; the drawing toolbar is hidden under 768 px (measure stays in the top bar there).
- Massive data can be compared once it is on this device; the compare picker has no Massive form.
