'use client';

// One chart window (design/09 §3): its chart, legend and, with several windows, a header row with
// its symbol, time frame, interval and menu. Pointing into a window makes it the active one, so
// workspace-wide controls (settings, shortcuts, export, headline) follow it.

import { useEffect, useRef } from 'react';
import { CalendarRange, Columns2, Crosshair, Ellipsis, Maximize2, Minimize2, Rows2, X } from 'lucide-react';
import { IconButton, Popover, PopoverContent, PopoverTrigger, cx } from '@/components/ui';
import { isLinked, type LinkKind } from '@/core/model/layout';
import { resolveColor } from '@/render/theme';
import { patchWindow, useWindows } from '@/state/windows';
import { useWorkspace } from '@/state/workspace';
import { RangeBar } from '../toolbar/RangeBar';
import { Legend } from '../legend/Legend';
import { ChartSettingsButton } from '../settings/ChartSettingsButton';
import { ChartHost } from './ChartHost';
import { OverviewStrip } from './OverviewStrip';
import { useActiveMeta, useChartTheme } from './hooks';
import { useWindowId, useWindowUi } from './window';
import { canSplit, closeWindow, setWindowLinked, splitWindow, toggleMaximise } from './windowActions';
import { LINK_GROUPS } from '@/core/model/layout';

function MenuItem({ icon, label, onClick, disabled, title }: { icon: React.ReactNode; label: string; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <button
      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface-2 disabled:opacity-40 disabled:hover:bg-transparent"
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {icon}
      {label}
    </button>
  );
}

function WindowMenu() {
  const id = useWindowId();
  const links = useWorkspace((s) => s.content.links);
  const count = useWorkspace((s) => s.content.windows.length);
  const maximised = useWindows((s) => s.maximised === id);
  useWindowUi((w) => w.size); // re-check split limits when the window is resized
  const right = canSplit('row', id);
  const down = canSplit('column', id);
  const link = (kind: LinkKind) => setWindowLinked(kind, !isLinked(links, kind, id), id);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton label="Window menu">
          <Ellipsis className="size-[1rem]" />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-1.5">
        <MenuItem icon={<Columns2 className="size-[0.875rem]" />} label="Split right" onClick={() => splitWindow('row', id)} disabled={!right.ok} title={right.reason} />
        <MenuItem icon={<Rows2 className="size-[0.875rem]" />} label="Split down" onClick={() => splitWindow('column', id)} disabled={!down.ok} title={down.reason} />
        <MenuItem
          icon={maximised ? <Minimize2 className="size-[0.875rem]" /> : <Maximize2 className="size-[0.875rem]" />}
          label={maximised ? 'Restore layout' : 'Maximise'}
          onClick={() => toggleMaximise(id)}
          disabled={count < 2}
        />
        <div className="my-1 h-px bg-line" />
        <MenuItem
          icon={<Crosshair className="size-[0.875rem]" />}
          label={isLinked(links, 'crosshair', id) ? '✓ Crosshair linked' : 'Link crosshair'}
          onClick={() => link('crosshair')}
          disabled={count < 2}
          title="Hovering a linked window shows the same time in the others"
        />
        <MenuItem
          icon={<CalendarRange className="size-[0.875rem]" />}
          label={isLinked(links, 'timeRange', id) ? '✓ Time range linked' : 'Link time range'}
          onClick={() => link('timeRange')}
          disabled={count < 2}
          title="Panning or zooming a linked window moves the others to the same dates"
        />
        <div className="my-1 h-px bg-line" />
        <MenuItem icon={<X className="size-[0.875rem]" />} label="Close window" onClick={() => closeWindow(id)} disabled={count < 2} />
      </PopoverContent>
    </Popover>
  );
}

/** Dots for the link groups this window is in (design/09 §2.3). */
function LinkDots() {
  const id = useWindowId();
  const links = useWorkspace((s) => s.content.links);
  const theme = useChartTheme();
  const kinds = (['crosshair', 'timeRange'] as const).filter((k) => isLinked(links, k, id));
  if (!kinds.length) return null;
  return (
    <span className="flex items-center gap-0.5" title={kinds.map((k) => (k === 'crosshair' ? 'Crosshair linked' : 'Time range linked')).join(' · ')}>
      {kinds.map((k) => (
        <span key={k} className="size-2 rounded-full" style={{ backgroundColor: resolveColor(LINK_GROUPS[k].color, theme) }} />
      ))}
    </span>
  );
}

function WindowHeader() {
  const meta = useActiveMeta();
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1">
      <LinkDots />
      <span className="max-w-[10rem] shrink-0 truncate text-sm font-semibold">{meta?.symbol ?? 'No data'}</span>
      <div className="min-w-0 flex-1">
        <RangeBar compact />
      </div>
      <WindowMenu />
    </div>
  );
}

export function ChartWindow({ several }: { several: boolean }) {
  const id = useWindowId();
  const ref = useRef<HTMLDivElement>(null);
  const loading = useWindowUi((w) => w.loading);
  const active = useWindows((s) => s.activeId === id);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (width: number, height: number) => patchWindow(id, { size: { width: Math.round(width), height: Math.round(height) } });
    // Measure now too: ResizeObserver doesn't fire in background tabs.
    measure(el.clientWidth, el.clientHeight);
    const ro = new ResizeObserver(([e]) => measure(e.contentRect.width, e.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, [id]);

  return (
    <div
      ref={ref}
      onPointerDownCapture={() => useWindows.getState().setActive(id)}
      onFocusCapture={() => useWindows.getState().setActive(id)}
      className={cx('flex h-full min-h-0 w-full min-w-0 flex-col bg-bg', several && 'rounded-md border', several && (active ? 'border-accent' : 'border-line'))}
    >
      {several && <WindowHeader />}
      <div className={cx('relative min-h-[8rem] flex-1', !several && 'min-h-[15rem] border-t border-line')}>
        {loading && (
          <div className="absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden">
            <div className="animate-progress h-full w-1/3 bg-accent" />
          </div>
        )}
        <ChartHost />
        <Legend />
        <ChartSettingsButton />
      </div>
      {!several && <OverviewStrip />}
    </div>
  );
}
