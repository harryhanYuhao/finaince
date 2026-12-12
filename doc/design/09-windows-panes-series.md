# 09 — Windows, panes and series

Status: **Implemented** 2026-12-05 (steps 9.1–9.7, §11). Proposed 2026-12-04; choices made while building are marked *As built* below, and [10](10-how-charts-work.md) describes how it works now. Replaces the single-chart layout of the chart tool. Extends [05 §2](05-chart-spec-and-rendering.md) (pane and series list), [07 stage 3](07-roadmap-and-quality.md) (compare mode, multi-chart, drawings) and [08 §4](08-workspaces-and-symbol-pages.md) (multi-chart).

## 0. Terms

| Level | What it is | Today |
|---|---|---|
| **Workspace** | The whole chart-tool canvas, saved as one document ([08 §1](08-workspaces-and-symbol-pages.md)) | One per open `/chart` |
| **Window** | A rectangle on the canvas with its own time frame, interval, time axis and chart engine | Exactly one |
| **Pane** | A horizontal band in a window with its own y-axis | Price pane + volume pane |
| **Series** | One thing drawn in a pane: price (candle or line), volume, later an indicator | One price series + volume |
| **Drawing** | A user annotation (line, ray, Fibonacci, note…) anchored to a series | Measure tool only |

A workspace holds windows, a window holds panes, a pane holds series. The time axis belongs to the window, not to a pane.

## 1. Goals and non-goals

Goals:

- Several windows on one canvas, each resizable.
- Several series in one window, compared on a percent axis.
- Keep today's look for the common case: one window, price pane on top, volume pane below.
- A drawing toolbar on the left.
- Every saved workspace keeps opening (v1 → v2 upgrade).

Not in this design: indicators (stage 2, they slot in as a series kind), a second price axis in one pane, floating windows, live data.

## 2. Window layout

### 2.1 Tiling, not floating

Windows **tile** the canvas: it is split into rows and columns, and the dividers between them can be dragged. Windows never overlap.

Floating windows were considered and rejected for now:

| | Tiling | Floating |
|---|---|---|
| Space use | Every pixel is chart | Gaps and hidden areas |
| Overlap, z-order, "lost" windows | Can't happen | Needs focus order, bring-to-front, off-screen recovery |
| Small screens | Collapses to tabs | No sensible fallback |
| Saved layout on another screen size | Ratios, scales cleanly | Pixel positions need re-fitting |

The layout is a **split tree**:

```ts
type LayoutNode =
  | { kind: 'window'; windowId: string }
  | { kind: 'split'; dir: 'row' | 'column'; sizes: number[]; children: LayoutNode[] };  // sizes sum to 1
```

- **Add window**: split the active window right or down. *As built (9.6):* the new window is a **copy** of the active one (data, compared series and settings) with its **crosshair linked** to it, since the common case is the same symbol at two intervals; change its symbol or interval in its header. Up to 4 windows.
- **Close window**: its space goes to its neighbour; the last window can't be closed.
- **Maximise**: one window temporarily fills the canvas (not saved).
- **Minimum size**: about 320 × 200 px; dividers stop there.
- **Narrow screens** (< 768 px): one window at a time, with tabs to switch. The split tree is kept, only hidden.

Ready-made layouts (2 side by side, 2 stacked, 2 × 2) are shortcuts that build a split tree.

### 2.2 Active window

One window is **active** (thin accent border, last clicked). Controls that exist once per workspace act on it: the settings panel, keyboard shortcuts, export, the headline and the stats strip. With one window this is exactly today's behaviour.

### 2.3 Link groups

Windows can be linked so that they follow each other:

| Link | Effect |
|---|---|
| Crosshair | Hovering one window shows the crosshair at the same time in the others |
| Time range | Panning or zooming one window moves the others to the same visible range |

A link group has a colour, shown as a dot in each member's header. Linking time range across windows with different intervals is allowed: the time span is shared, not the bar count. *As built (9.6):* one group per kind (crosshair, time range), toggled from each window's menu; a window split from another joins the crosshair group with it. A window that is following another's time range doesn't pass its own move on for 0.5 s, so linked windows can't echo each other. Several coloured groups can come later.

## 3. Windows

### 3.1 Window header

Each window has a compact header row:

`[● link] SPX ▾  + compare │ 1D ▾ │ 1M 3M 6M YTD 1Y 5Y 10Y MAX ▾ │ ⚙ ⤢ ✕`

- Series chips (name and colour); clicking one selects it for the settings panel; `+ compare` adds a series.
- Interval and time frame: one each per window; all series in the window use them.
- Settings, maximise, close.

When the window is narrow, the time-frame buttons collapse into a menu. The headline (big price and change) and the stats strip stay outside the windows and show the **active window's** selected series. The overview strip belongs to each window and is hidden when the window is shorter than about 360 px.

### 3.2 One engine per window

Each window has its own `KlcEngine` (one KLineChart instance). Windows share the data worker and its derivation cache, so two windows on the same data and interval cost one resample.

## 4. Panes

All panes are alike: an id, a height share and a list of series. **Pane 0** takes any spare height and is the one the anchor series lives in (§5.2); nothing else about it is special.

- Pane dividers can be dragged; heights are saved as shares of the window.
- A pane can be collapsed to its title bar.
- A series can be moved to a **new pane** or into **another pane** from its chip menu. That is the answer when a percent comparison makes no sense (§7.3).
- A pane with no series left is removed.

**KLineChart mapping:** pane 0 is `candle_pane`; other panes are indicator panes created with our own pane ids. The x-axis is KLineChart's own and belongs to the window.

## 5. Series

### 5.1 Kinds

| Kind | Settings | Notes |
|---|---|---|
| `price` | data reference, display (`candle` or `line`), today's candle and line settings, colour | Most series |
| `volume` | `follows` (a price series id), linear or log, colour by direction | Uses that series' bars |
| `indicator` | Stage 2 | Inputs refer to a series id |

Colours of added series come from the categorical set `accent.2…6` ([06](06-ui-ux.md)), skipping colours already used in the window.

### 5.2 The anchor series

KLineChart has one main data stream per instance. The **first price series of pane 0** is the window's **anchor**: it is fed to KLineChart's main stream, and every other series is drawn by our custom indicators from the shared timeline (§6). The anchor is an internal detail: if the user removes it, the next price series in pane 0 becomes the anchor; if none is left, the first price series of the next pane moves into pane 0.

### 5.3 Candles or lines

The anchor can be a candle or a line series, as today. Other price series are **lines** in v2: several candle series on one axis are unreadable, and drawing candles from a custom indicator is extra work for little use. Candle display for non-anchor series can come later if it is asked for.

## 6. The shared timeline

Series in one window can have different trading hours and holidays (gold trades almost around the clock, the S&P 500 doesn't, Shanghai has different holidays), and different source intervals.

### 6.1 Aligning bars

The worker builds one timeline per window:

1. Each series is resampled to the window interval as today ([04](04-transforms-candle-and-line.md)), using the window's alignment.
2. For daily and longer intervals, buckets are labelled by **trading date** in each series' own session, so the bar for "Monday" means Monday's session in every series. For intraday intervals, buckets are absolute times.
3. ~~The timeline is the **union** of all bucket times.~~ **As built (9.5): the timeline is the anchor's bars.** KLineChart's time axis comes from the main data stream, and it can't draw a bar without prices, so compare values are matched to the anchor's bars by bucket key: the calendar bucket of the trading date, in each series' own session, for daily and longer intervals; the absolute time bucket for intraday ones. A compare value at a time the anchor has no bar is left out. A series with no bar at an anchor bar has **no value** there: its line connects across the hole and the legend shows "—". No value is ever filled in. (Breaking the line when *show gaps* is on is not done yet.)
4. Compare series are always bucketed by calendar, even when the anchor uses a rolling alignment; with rolling buckets the match is by the calendar bucket of each rolling bucket's first bar.

### 6.2 Intervals that don't fit every series

A window's interval must be at least the **coarsest source interval** of its series: a daily-only series can't be shown at 5 minutes.

- The interval menu only offers intervals every series supports.
- Adding a coarser series to a finer window raises the window's interval, with a message saying so. The change is one undo step together with the add.

### 6.3 Paging

KLineChart's `DataLoader` pages the shared timeline, not one series. The worker gets a new call:

```ts
windowPage(spec: WindowDerivation, endBefore: number | null, maxBars: number): Promise<WindowPage>;
// WindowPage: shared time column + per-series columns (OHLC or value, NaN where missing)
```

`WindowDerivation` is the list of the series' `DerivationSpec`s plus the window interval and alignment. Each series' derivation stays cached under its own key; only the merge step is new.

## 7. Y axis and scales

### 7.1 Scale per pane

```ts
interface PaneScale {
  mode: 'auto' | 'price' | 'percent' | 'indexed100';
  log: boolean;
}
```

- **`auto`** (default): `price` when the pane has one price series, `percent` when it has two or more.
- `log` combines with any mode (a log percent axis is the honest way to compare long histories). *Not yet with re-based series (9.5):* while a pane compares series it shows percent or indexed 100, and linear/log are disabled in the settings.
- A volume pane uses `price` mode (its own units).

### 7.2 Percent from where

Percent is measured from the **first visible bar**: each series is 0 % at the left edge of the view, and the axis re-bases while panning and zooming. "First visible" means KLineChart's `realFrom`, not `from`, which includes off-screen bars (spike-notes 9.4). A series with no value at the first visible bar uses its first value inside the view.

A fixed base date (`baseline: { mode: 'date', time }`) is a later option; the first-visible rule needs no setting and matches what users know from other tools.

### 7.3 When percent doesn't work

- **Values at or below zero** in view (some yields, spreads, P&L series): percent change is undefined. The pane shows a message and offers to move that series to its own pane.
- **Rates against prices** (gold against the 10-year yield): percent change of a yield is technically valid but misleading. The data model has no units yet, so v2 can't detect this; the series chip menu makes *Move to new pane* one click.
- **A second price axis** (left and right axes in one pane) is not part of v2's first version, but the spike found that KLineChart 10.1 supports it natively (`createYAxis`, `yAxisId` on an indicator; spike-notes 9.4). A series chip option *Own axis* is a small later addition.

## 8. Drawing toolbar and annotations

### 8.1 Toolbar

A vertical toolbar on the **left edge of the canvas**, shared by all windows:

- Cursor, crosshair mode, measure (today's measure tool moves here).
- Lines: segment, ray, horizontal line, vertical line, price channel.
- Fibonacci retracement, text, note.
- Magnet (snap to OHLC), lock all, hide all, delete all in the window.

A tool applies to the window and pane where the user clicks. `Esc` cancels; the last used style per tool is kept in preferences.

### 8.2 Saved drawings

Drawings are saved in the window, in data coordinates:

```ts
interface AnnotationSpec {
  id: string;
  tool: 'segment' | 'ray' | 'hline' | 'vline' | 'channel' | 'fib' | 'text' | 'note';
  paneId: string;
  seriesId: string | null;              // the series the values refer to; null for vertical lines
  points: { time: number; value: number }[];   // value in the series' own units
  style: { color: ColorToken; width: 1 | 2 | 3 | 4; dash: 'solid' | 'dash' | 'dot' };
  text?: string;
  locked: boolean;
}
```

Values are stored in the anchored series' **own units**, not in axis units. When the pane shows percent, they are converted for display, so a drawing stays on the same prices when the axis switches between price and percent, and when the interval changes. Deleting a series deletes its drawings (one undo step).

*As built (9.7):*
- Drawings are KLineChart overlays under the drawing's id. In the price pane the values are the **anchor's prices**: the percent and indexed axes keep price units and only relabel them (spike 9.4), so no conversion is needed and a drawing stays on its prices when the scale changes (checked: same pixel as candles at that price under both). In a series' own pane the values are that series' units.
- A drawing is anchored to the first price series of its pane (the anchor in the price pane); vertical lines to none. Drawings follow their series when it moves to another pane, and are removed with it or with their pane.
- Picking a tool arms it in every window; the first click decides the window and pane, and the other windows are disarmed. One drawing per pick; Esc disarms.
- Text and note are our own `fxText` overlay: a label, or a label on a coloured box (one line). The text is entered in a dialog; double-clicking edits it; empty text removes it.
- Selecting a drawing (KLineChart's own selection) makes Delete remove it and the style button restyle it. The last style per tool and the magnet are preferences. Lock all and delete all act on the active window; hide all is per window and not saved.
- Not yet: drawings anchored to a compare series in the price pane (they would have to move with its re-basing), several-line notes, and a phone layout for the toolbar (hidden below 768 px; measure stays in the top bar there).

## 9. Workspace format v2

```ts
interface WorkspaceDoc {
  format: 'finaince.workspace';
  version: 2;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  layout: LayoutNode;                    // §2.1
  windows: WindowSpec[];
  activeWindowId: string;
  links: LinkGroup[];                    // §2.3
}

interface LinkGroup { id: string; color: ColorToken; crosshair: boolean; timeRange: boolean; windowIds: string[] }

interface WindowSpec {
  id: string;
  timeFrame: TimeFrame;
  interval: Interval | 'base' | 'auto';
  alignment: Alignment;
  displayZone: DisplayZone;
  showGaps: boolean;
  grid: boolean;
  panes: PaneSpec[];
  annotations: AnnotationSpec[];
}

interface PaneSpec { id: string; height: number; collapsed: boolean; scale: PaneScale; series: SeriesSpec[] }

type SeriesSpec =
  | { kind: 'price'; id: string; data: DataRef | null; datasetId: string | null; display: 'candle' | 'line';
      candle: { style: CandleStyle; showIncomplete: boolean };
      line: Omit<LineSettings, 'step'>; color: ColorToken }
  | { kind: 'volume'; id: string; follows: string; log: boolean };
```

The window `interval` replaces both today's `candle.interval` and `line.step`: a window has one interval, and `'auto'` (today's line *Auto* step) becomes available for candles too. Switching between candles and line keeps the interval. *Auto* picks the coarsest step at which the time frame fits: at least 3 px per candle, 0.5 px per line point.

### 9.1 Upgrade from v1

`parseWorkspace` gains a pure `v1 → v2` step. Each v1 chart becomes one window:

| v1 `ChartSpec` | v2 |
|---|---|
| `data`, `datasetId`, `chartType`, `candle.style`, `candle.showIncomplete`, `line.*` | Pane 0, series 0 (`price`) |
| `candle.interval` (candle) or `line.step` (line) | `window.interval` |
| `candle.alignment` | `window.alignment` |
| `timeFrame`, `displayZone`, `showGaps`, `grid` | `window.*` |
| `scale` | Pane 0 `scale`: `linear` → `price`, `log` → `price` + `log`, `percent`, `indexed100` |
| `volume` (`linear` / `log`) | Pane 1 with a `volume` series following series 0; `off` → no pane 1 |
| `layout: { kind: 'single' }` | `{ kind: 'window', windowId }` |

v1 charts with more than one entry in `charts[]` (none exist yet) become a row split. Tests cover round-trips of every v1 field and the fixtures already in `tests/workspace.test.ts`.

The old `ChartSpec` type stays only inside the upgrade code (`core/model/legacy.ts`). `design/05 §2` is superseded by this section.

**Transitional `ChartView`** (step 9.2): until the engine learns panes and several series, the engine, the pipeline and the read-outs use `chartView(window)`, a flat, read-only view of the window's anchor series and its volume. It is derived on every change and never stored or edited; all edits go to the window and its series. Steps 9.3 and 9.5 shrink it and then remove it.

## 10. State and engine changes

The main cost of this redesign is state that is global today but belongs to one window.

| Today | v2 |
|---|---|
| `useWorkspace.spec`: one `ChartSpec`, with undo | `useWorkspace.doc`: the whole `WorkspaceDoc`; `update(recipe)` edits it; **one undo history for the workspace** (closing a window is undoable) |
| `useUi`: `visibleRange`, `stats`, `overflow`, `loading`, `rangeNonce`, `measuring`, `derivation`, `lastBar` | A per-window runtime store keyed by window id; components get their window id from a `WindowContext` |
| `engineRef`: one engine | A registry `windowId → KlcEngine`; toolbar actions use the active window's engine |
| `hoverBus`: one stream | One per window, plus a link-group bus that re-emits crosshair time to linked windows |
| `useActiveMeta()`: the chart's dataset | `useSeriesMeta(seriesId)`; the window header and settings panel use the selected series |
| Settings panel edits the chart | Edits the active window and its selected series |
| `useUi` dialogs (`settingsOpen`, `exportOpen`, …) | Stay global |

Undo across the whole workspace: when an undo step belongs to a window other than the active one, that window becomes active, so the change is visible.

## 11. Build order

Each step ships on its own and leaves the app working.

| # | Step | Done when |
|---|---|---|
| 9.1 | **Per-window state**, still one window | `useUi` chart fields, `engineRef` and `hoverBus` are per window; `WindowContext` in place; no visible change; all tests pass |
| 9.2 | **Format v2** and upgrade | Workspaces load, save, export and import as v2; v1 files and the pre-workspace key upgrade; window interval replaces candle interval / line step in the UI |
| 9.3 | **Panes** | Pane heights draggable and saved; volume is a series; move series to a new pane (the model operation; its menu comes with series chips in 9.5, since with one price series only volume could move and it can't share the price pane) |
| 9.4 | **Spike** (done 2026-12-04, see spike-notes) | Confirm: custom indicator draws several aligned lines with crosshair values; one y-axis per pane; percent re-base on scroll performs at 10k bars × 5 series. Findings in `spike-notes.md` |
| 9.5 | **Compare** (done 2026-12-05) | `+ compare` adds a series; shared timeline in the worker (§6); `auto` percent axis; "—" for missing values; ≤ 0 message. Added from data on this device, the sample or a file (Massive data appears once loaded); series chips move a series to its own pane or remove it |
| 9.6 | **Several windows** (done 2026-12-05) | Split tree, dividers, add / close / maximise, active window, tabs on phones, link groups. Windows are positioned flat from the tree, so re-arranging never remounts a chart. Pointing into a window makes it active. With several windows each gets a one-line header (symbol, time frame menu, chart type, interval, window menu); the overview strip and the "bars shown" note are left out of window headers for now |
| 9.7 | **Drawings** (done 2026-12-05) | Left toolbar, tools of §8.1, saved annotations, percent-safe values |

9.1 carries the most risk: it touches every chart component without visible gain, so it gets its own review before 9.2 starts.

## 12. Open questions

1. **Headline and stats with several windows.** This design shows them for the active window only. Alternative: a small stats line inside each window. Decide after 9.6 is usable.
2. **Linked time range with different intervals.** Sharing the span is simplest; sharing the right edge only (each window keeps its zoom) may feel better. Try both in 9.6.
3. **Units.** Knowing that a series is a price, a rate or an index would let `auto` pick separate panes for unlike series (§7.3). Needs a unit field in `DatasetMeta`; not planned yet.
4. **Mobile drawing.** The left toolbar does not fit phones; a bottom sheet is likely, decided in 9.7.
