'use client';

// Compare mode controls in the chart legend (design/09 §3.1, §5, §7.3): a chip per compared series
// with its value and % at the hovered (or last) bar, its menu, and "+ Compare".

import { useRef, useState } from 'react';
import { AlertTriangle, FileUp, Plus } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger, cx } from '@/components/ui';
import { MAX_COMPARE, type CompareView } from '@/core/model/spec';
import { dataLabel } from '@/core/model/workspace';
import { intervalLongLabel } from '@/core/time/interval';
import { formatDateShort, formatPrice } from '@/render/format';
import { resolveColor } from '@/render/theme';
import type { HoverBar } from '@/render/events';
import type { DatasetMeta } from '@/core/model/types';
import { useDatasets } from '@/state/datasets';
import { sourceOf } from '@/sources/registry';
import { useChartTheme, useCompareMetas } from '../workspace/hooks';
import { useChartView, useWindowId, useWindowUi } from '../workspace/window';
import { addCompareFile, addCompareFromDevice, addCompareSample, moveCompare, removeCompare } from './actions';

function pctText(p: number | null): string {
  if (p === null) return '';
  return `${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(2)}%`;
}

function SeriesChip({ c, meta, at, issue, color }: { c: CompareView; meta: DatasetMeta | null; at: HoverBar['compare'][number] | undefined; issue: boolean; color: string }) {
  const windowId = useWindowId();
  const label = meta?.symbol ?? dataLabel(c.data);
  const value = !meta ? 'not loaded' : issue ? '≤ 0 in view' : at?.value == null ? '—' : `${formatPrice(at.value, meta.precision)} ${pctText(at.pct)}`;
  const ownPane = c.paneIndex > 0;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={`${label}: compared series`}
          className={cx(
            'inline-flex h-6 items-center gap-1.5 rounded-md border px-1.5 text-xs font-medium backdrop-blur transition-colors',
            issue ? 'border-warn/40 bg-warn/10 text-warn hover:bg-warn/20' : 'border-line bg-surface/80 hover:bg-surface-2',
          )}
        >
          <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
          <span>{label}</span>
          <span className="tabular font-normal text-muted">{value}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-60 p-1.5">
        <div className="px-2 pb-1 pt-1.5 text-xs text-muted">
          {meta ? `${intervalLongLabel(meta.baseInterval)} · ${formatDateShort(meta.range.from)} – ${formatDateShort(meta.range.to)}` : 'Its data is not on this device.'}
        </div>
        <button className="w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface-2" onClick={() => moveCompare(c.id, ownPane ? 'first' : 'new', windowId)}>
          {ownPane ? 'Back to the price pane (percent)' : 'Move to its own pane (own units)'}
        </button>
        <button className="w-full rounded-lg px-2 py-1.5 text-left text-sm text-down hover:bg-surface-2" onClick={() => removeCompare(c.id, windowId)}>
          Remove from chart
        </button>
      </PopoverContent>
    </Popover>
  );
}

function AddCompare({ exclude, full }: { exclude: Set<string>; full: boolean }) {
  const metas = useDatasets((s) => s.metas);
  const [open, setOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const available = Object.values(metas).filter((m) => !exclude.has(m.id));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={full}
          title={full ? `Up to ${MAX_COMPARE} series can be compared` : 'Add a series to compare, re-based to the first bar on screen'}
          className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-line bg-surface/80 px-1.5 text-xs font-medium text-muted backdrop-blur hover:bg-surface-2 hover:text-ink disabled:opacity-50"
        >
          <Plus className="size-[0.75rem]" /> Compare
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-1.5">
        <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-muted">Compare with · saved on this device</div>
        {available.length === 0 && <div className="px-2 py-2 text-sm text-muted">No other data on this device yet.</div>}
        {available.map((m) => (
          <button key={m.id} className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-surface-2" onClick={() => {
              setOpen(false);
              void addCompareFromDevice(m.id);
            }}>
            <div className="truncate text-sm font-medium">
              {m.symbol} <span className="font-normal text-muted">· {sourceOf(m.origin).label}</span>
            </div>
            <div className="truncate text-xs text-muted">
              {intervalLongLabel(m.baseInterval)} · {formatDateShort(m.range.from)} – {formatDateShort(m.range.to)}
            </div>
          </button>
        ))}
        <div className="my-1 h-px bg-line" />
        <button
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-2"
          onClick={() => {
            setOpen(false);
            fileRef.current?.click();
          }}
        >
          <FileUp className="size-[0.875rem]" /> Compare with a file…
        </button>
        <button className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-2" onClick={() => {
            setOpen(false);
            void addCompareSample();
          }}>
          <span className="w-3.5 text-center">◆</span> Compare with the US 500 sample
        </button>
      </PopoverContent>
      {/* Outside the popup, so closing it can't drop a file chosen meanwhile. */}
      <input
        ref={fileRef}
        type="file"
        aria-label="File to compare"
        accept=".csv,.txt,.json,text/csv,application/json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void addCompareFile(f);
          e.target.value = '';
        }}
      />
    </Popover>
  );
}

/** Compared series, "+ Compare", and a note for series that can't be shown in percent. */
export function CompareBar({ bar }: { bar: HoverBar | null }) {
  const view = useChartView();
  const metas = useCompareMetas();
  const theme = useChartTheme();
  const windowId = useWindowId();
  const reported = useWindowUi((w) => w.compareIssues);
  if (!view?.datasetId) return null;
  const compares = view.compares;
  const exclude = new Set([view.datasetId, ...compares.map((c) => c.datasetId ?? '')]);
  // Only series re-based in the price pane can have this problem.
  const issues = reported.filter((id) => compares.some((c) => c.id === id && c.paneIndex === 0));
  const troubled = compares.filter((c) => issues.includes(c.id));
  return (
    <>
      <div className="pointer-events-auto flex flex-wrap items-center gap-1">
        {compares.map((c, i) => (
          <SeriesChip key={c.id} c={c} meta={metas[i]} at={bar?.compare[i]} issue={issues.includes(c.id)} color={resolveColor(c.color, theme)} />
        ))}
        <AddCompare exclude={exclude} full={compares.length >= MAX_COMPARE} />
      </div>
      {troubled.map((c) => (
        <p key={c.id} className="pointer-events-auto flex max-w-xl items-start gap-1.5 rounded-md bg-warn/10 px-2 py-1 text-warn">
          <AlertTriangle className="mt-0.5 size-[0.8125rem] shrink-0" />
          <span>
            {metas[compares.indexOf(c)]?.symbol ?? dataLabel(c.data)} has values at or below zero in view, so a percent change from the first bar isn&apos;t defined.{' '}
            <button className="font-medium underline" onClick={() => moveCompare(c.id, 'new', windowId)}>
              Show it in its own pane
            </button>
          </span>
        </p>
      ))}
    </>
  );
}
