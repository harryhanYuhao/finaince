# Implementation notes — Stage 1 (2026-11-23)

Findings from building milestones 1.0–1.8, including the KLineChart spike items (01 §2.4), and where the code differs from the design.

## Spike items

| ID | Result |
|---|---|
| S1 Worker bundling | **Works** with Turbopack in `next dev` and `next build`. `new Worker(new URL('./data.worker.ts', import.meta.url), { type: 'module' })` produces a separate worker chunk |
| S2 DataLoader + `setPeriod` | **Works.** ⚠ In KLineChart v10, `getBars({ type: 'forward' })` asks for **older** data (prepended, `timestamp` = oldest loaded bar) and `'backward'` asks for newer data. The docs were corrected. `setSymbol`, `setPeriod` and `setDataLoader` each call `resetData()`. Range requests that arrive while an `init` load is in flight must be queued (`initPending` in `KlcEngine`), or the stale range wins |
| S3 Line mode | **Works:** `candle.type: 'area'` with `area.value: 'line'` (a field on each `KLineData`) for the raw line. The `FX_LINE` custom indicator draws the smoothed line, step and baseline styles itself (`draw` returns `true`). The y-axis range of the candle pane uses the `area.value` field plus the indicator's figure values. The indicator must reset `ctx.setLineDash([])`, because the canvas inherits the dashed price-mark style |
| S4 Trading-date labels | **Works** via `setFormatter({ formatDate })`. Daily-and-longer bars format the trading date (`tradingDay()` → civil date). KLineChart's tick placement still uses its own calendar logic, so a year tick can land one bar late around New Year. This is cosmetic |
| S5 100k-bar performance | **Not measured yet.** The sample has 1.5k bars. To do: synthetic 1M-bar benchmark (07 §2) |
| S6 Export resolution | `getConvertPictureUrl` renders at the device pixel ratio. The planned 2× off-screen resize for PDF is **not implemented**. PDFs embed the on-screen resolution |

## Other library findings

- `setBarSpace` silently ignores values outside `layout.barSpaceLimit`, so the engine clamps itself. Limits used: min 0.5 px (lines), max 160 px (so short ranges like 1Y of monthly bars fit the width).
- KLineChart's built-in hotkeys are disabled (`hotkey: { enabled: false }`) so our shortcuts (05 §6) don't double-scroll.
- The built-in `VOL` indicator with `calcParams: []` gives a plain volume pane without MA lines. No custom `FX_VOL` was needed.
- `overrideYAxis({ paneId, name })` swaps the axis type (`normal` / `logarithm` / `percentage` / our `indexed100`).
- The y-axis `percentage` type uses the first visible bar's `close` as base. In line mode with a non-close price source the base is the close, not the line value. *Superseded:* replaced by our own `fxPercent` axis (spike 9.4 below).

## Deviations from the design

| Design | Implementation (stage 1) | Why |
|---|---|---|
| `ChartSpec.panes[].series[]` (05 §2) | Flat v1 spec: one main series + `volume` setting (`src/core/model/spec.ts`) | Enough for stage 1. The panes form arrives with indicators in stage 2 through a `v1 → v2` migration |
| Hatched or outlined incomplete bar | Translucent fill + stronger border via the per-bar colour callback | Simpler; still clearly different. An outline overlay can be added later |
| Gap marker tooltip text | Dotted vertical line only. Gap dates are listed in Data notes | KLineChart overlays have no hover tooltip API; to revisit |
| Overview strip as a second KLineChart instance | Plain `<canvas>` with a min/max envelope from the worker | Lighter, no second chart instance |
| Shift+drag measure | Toolbar button / `M` key, then click two points | KLineChart overlays are created in click-step mode |
| Playwright E2E + visual tests (07 §2) | **Not set up yet.** Unit and property tests (Vitest, 32 tests) cover core, ingest and pipeline. The UI was checked manually in a browser | To add with CI |

## Code audit (2026-11-23)

Defects found and fixed. Each has a regression test in `tests/audit.test.ts`:

| Area | Defect | Fix |
|---|---|---|
| Ingest | `YYYYMMDD` dates (e.g. `20240301`) were read as epoch seconds in 1970 | New `compact-date` time kind with calendar validation |
| Ingest | Semicolon files with decimal commas (`975,25`) lost the comma: 97525 | Decimal comma detected from the close column of `;` files |
| Ingest | Every price was rounded to a precision inferred from closes only (an 11.25 high became 11.3) | Prices are never rounded to the display precision (only float noise at 8 decimals). Display precision = what 99% of closes need, raised when most (75%) opens/highs/lows need more. Revised after real Massive data: ~15% of SPY highs/lows are sub-penny prints, which must not make every price show 4 decimals |
| Ingest | Re-importing a file with a different column mapping kept the same dataset id, so the chart didn't reload | The confirmed mapping is part of the id |
| Ingest | Gaps in multi-year data were counted in years, not bars | Divide by the interval count |
| Intervals | Bases that don't tile a day (7m, 5h) were accepted for daily and longer targets | `checkTarget` requires 1440 % m = 0 and 24 % h = 0 |
| Resample | Edge buckets were compared with calendar time, so full months of daily data (~21 bars, not 30) were flagged partial/incomplete and left out of stats | Compare with the median bars per bucket in the data |
| Smoothing | One NaN (e.g. a price ≤ 0 in log space) blanked the SMA/WMA/EMA for the rest of the series | NaN blanks only the windows that contain it; EMA re-seeds |
| Stats | Daily/intraday volatility was annualised with √365 instead of ≈√252 (+20%) | Bars per year measured from the series for day-and-finer intervals |
| Overview | All-NaN buckets produced ±Infinity and broke the drawing; width was 0 in background tabs; arrow keys also scrolled the chart | NaN buckets skipped; synchronous width; key events stop at the strip |
| Range stats | A failed stats request was an unhandled promise rejection | Caught; stats cleared |
| Export | Long notes ran off the PDF page; symbols like `EUR/USD` produced invalid file names | Notes wrapped; `safeFileName` |
| Chart | Animated range changes never finished when `requestAnimationFrame` was paused (hidden views) | Jump without animation after 400 ms if the range wasn't reached |

Known and left as is: `listDatasets` reads whole datasets from IndexedDB to list their metadata (slow with many large files). Storing the metadata separately is a stage-2 change.

## Massive, first real data (2026-11-23)

- Daily `t` is 05:00 UTC in winter (midnight New York), so the session is inferred as New York 00:00 and trading dates are correct.
- Volume can be fractional (`151413318.848991`).
- See the precision row above for sub-penny highs and lows.

## Spike 9.4: compare mode on KLineChart (2026-12-04)

Throwaway page with 10,000 daily bars: anchor candles plus 4 compare series (one with 5% random holes, one starting at bar 3,000), all in the price pane. KLineChart 10.1.0. The page was deleted after this write-up; the approach is described below.

| Question (design/09 §11, 9.4) | Result |
|---|---|
| A custom indicator draws several aligned lines with crosshair values | **Works.** Compare values ride on each `KLineData` (the spike used `cmp: number[]`; the real version should carry columns from the worker's shared timeline, design/09 §6.3). The indicator has **no `figures`** and draws everything in `draw` (returns `true`). `createTooltipDataSource` returns one legend per series, `value (±x.x%)` or `—` at a hole; values matched the data exactly at a bar with a hole |
| One y-axis per pane | **Wrong assumption: KLineChart 10.1 supports several y-axes per pane.** Public API: `chart.createYAxis({ paneId, id, position: 'left' })`, `removeYAxis`, `getYAxes`, and `yAxisId` on an indicator. A second axis on the left got its own range from that indicator's values only, and the percent axis on the right was unaffected. The plot narrows by the axis width (60 px). Ticks use the indicator's `precision` (default 4 decimals) |
| Percent re-basing on scroll at 10k bars × 5 series | **Cheap.** Re-basing plus drawing 4 lines over ~1,930 on-screen bars (0.5 px bars): **p50 0.5 ms, p95 1.4 ms** per scroll or zoom step; worst single step 6.7 ms (likely GC). Measured by calling the axis `createRange` and the indicator `draw` directly at each step, because the browser pane was hidden and `requestAnimationFrame` paused, so whole frames could not be timed. KLineChart's own candle drawing is the same as today and not part of this |

### How the percent axis works

- A custom y-axis (`registerYAxis`) keeps values in **anchor-price units**, so KLineChart still draws the candles, and labels them as percent: `real = (value / base₀ − 1) × 100`, base₀ = anchor close at the first on-screen bar.
- Its `createRange` widens KLineChart's default range (candles only, because the compare indicator has no figures) to include every compare series re-based to the same units: `y = base₀ × v / baseₖ`, baseₖ = series *k*'s first value on screen.
- The indicator draws each series at `yAxis.convertToPixel(base₀ × v / baseₖ)`, so every line starts at the anchor's first candle (checked: all at the same pixel).
- A series with no value at the left edge re-bases at its first value in view (checked with the series that starts at bar 3,000: `—` before, `0.0%` at its first bar).
- Holes: the spike connects across them; the real version follows *show gaps* (design/09 §6.1).

### Library findings

- **`getVisibleRange().from/to` include a buffer of off-screen bars** (8 bars, 83 px to the left at 10 px bars). `realFrom/realTo` are the bars on screen (`realTo` runs past the data into the right margin; clamp it). After `scrollByDistance`, `realFrom/realTo` update at once but `from/to` only on the next layout. Re-basing must use `realFrom`, clamped to the data.
- ⚠ **Existing bug found:** KLineChart's built-in `percentage` axis, and our `indexed100` axis copied from it, take the base at `from`, a bar off-screen. So today's "Percent from first visible bar" and "Indexed to 100" scales are measured from a bar slightly left of the edge. **Fixed** the same day: our own `fxPercent` axis and `indexed100` re-base at the first on-screen bar (`src/render/klc/onScreen.ts`), by its line value (the close for candles), which also settles the earlier note about non-close price sources. The visible range sent to range stats and the headline uses the on-screen bars too, so the axis's 0 % and the headline's change agree.
- `chart.executeAction` (public) only handles `onCrosshairChange`; other actions such as `onPaneDrag` are fired by the internal store (`getChartStore().executeAction`). Useful for tests.
- An indicator whose `figures` is empty adds nothing to the y-range; the axis `createRange` is the place to include values the indicator draws itself.

### Follow-up in 9.5: edge bars

Even `realFrom` counts a bar that is cut in half at the left edge (its centre off screen). Data reloads keep "the dates in view" by refitting them, so the cut bar was made room for each time and the view zoomed out by one bar per reload (measured: 56 → 57 → 58 … bars on each add or remove of a compare series; before the base fix it was 8 bars at a time). Bars now count as on screen only when their centre is (`visibleBars` in `register.ts`, `onScreenBars` with `centre`); the same rule is the base of re-based scales and the range of the stats, and the view stays put across reloads.

## Code audit (2026-12-08)

Defects found while adding tests for steps 9.1–9.7. Each has a regression test.

| Area | Defect | Fix | Test |
|---|---|---|---|
| Import | Line and candle settings in a stored or imported workspace were merged into the defaults unchecked (v1 and v2). An unknown smoothing method crashed the legend; a Gaussian sigma of 10⁹ made the worker build an enormous kernel; widths, styles and price sources outside the allowed values got through | `core/model/validate.ts`: every field checked and clamped to the settings panel's ranges (Savitzky–Golay windows kept odd), for both formats | `validate.test.ts`, incl. property tests: any input parses without throwing, to valid settings, and re-parsing changes nothing |
| Import | Custom time frames accepted month 13, day 40 (or 29 Feb in a non-leap year), negative or zero spans and any year | Month 1–12, a day that exists in that month, span 1–1000, years 1800–2200; otherwise the default | `validate.test.ts` |
| Data | Removing a dataset from the device unbound it only from the active window's main series. Other windows and compared series kept the binding and the worker failed on every reload | `unbindDataset` unbinds every series bound to it, in every window and undo step | `windows.test.ts`; checked in the browser |
| Layout | The "one window" preset closed windows one by one: several undo steps | One update, one undo step | `windows.test.ts` |
| Links | A linked crosshair past the end of another window's data showed that window's last bar as if it covered the time | Hidden when the time is more than a bar past the last bar | — (engine; KLineChart needs a browser) |

The re-basing helpers moved from `register.ts` to `render/klc/rebase.ts`, which imports only KLineChart's types, so they are tested in Node (`rebase.test.ts`). Property tests in `properties.test.ts` cover the layout tree under any sequence of splits, closes and divider drags, compare alignment (no invented values), on-screen bars and the shared interval.
