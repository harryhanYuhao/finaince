'use client';

// The workspace canvas (design/09 §2): windows tiled by the layout's split tree, with draggable
// dividers. Windows are positioned flat, not nested, so re-arranging them never remounts a chart
// (which would reload its data and lose its view). On narrow screens one window shows at a time.

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { cx } from '@/components/ui';
import { windowIds } from '@/core/model/layout';
import type { LayoutNode } from '@/core/model/spec';
import { dataLabel } from '@/core/model/workspace';
import { anchorOf } from '@/core/model/spec';
import { useDatasets } from '@/state/datasets';
import { useWindows } from '@/state/windows';
import { useWorkspace } from '@/state/workspace';
import { ChartWindow } from './ChartWindow';
import { WindowProvider } from './window';
import { MIN_WINDOW, setLayoutSizes } from './windowActions';

interface Rect {
  l: number;
  t: number;
  w: number;
  h: number;
}

interface Divider {
  key: string;
  dir: 'row' | 'column';
  path: number[];
  /** Divider between children `index - 1` and `index`. */
  index: number;
  sizes: number[];
  split: Rect;
  /** Position inside the split, 0…1 along its axis. */
  at: number;
}

function place(node: LayoutNode, rect: Rect, path: number[], windows: Map<string, Rect>, dividers: Divider[]): void {
  if (node.kind === 'window') {
    windows.set(node.windowId, rect);
    return;
  }
  let at = 0;
  node.children.forEach((child, i) => {
    const size = node.sizes[i];
    if (i > 0) dividers.push({ key: `${path.join('.')}:${i}`, dir: node.dir, path, index: i, sizes: node.sizes, split: rect, at });
    const r = node.dir === 'row' ? { l: rect.l + rect.w * at, t: rect.t, w: rect.w * size, h: rect.h } : { l: rect.l, t: rect.t + rect.h * at, w: rect.w, h: rect.h * size };
    place(child, r, [...path, i], windows, dividers);
    at += size;
  });
}

const pct = (v: number) => `${v * 100}%`;

function subscribeNarrow(cb: () => void) {
  const mq = matchMedia('(max-width: 767px)');
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}

function DividerHandle({ d, container }: { d: Divider; container: React.RefObject<HTMLDivElement | null> }) {
  const row = d.dir === 'row';
  const style: React.CSSProperties = row
    ? { left: pct(d.split.l + d.split.w * d.at), top: pct(d.split.t), height: pct(d.split.h), width: 8, transform: 'translateX(-50%)' }
    : { top: pct(d.split.t + d.split.h * d.at), left: pct(d.split.l), width: pct(d.split.w), height: 8, transform: 'translateY(-50%)' };
  return (
    <div
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label="Resize windows"
      className={cx('group absolute z-20 flex items-center justify-center', row ? 'cursor-col-resize' : 'cursor-row-resize')}
      style={style}
      onPointerDown={(e) => {
        const box = container.current?.getBoundingClientRect();
        if (!box) return;
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        const splitPx = row ? box.width * d.split.w : box.height * d.split.h;
        const start = row ? e.clientX : e.clientY;
        const sizes = [...d.sizes];
        const pair = sizes[d.index - 1] + sizes[d.index];
        // Keep both windows at least the minimum size, or half the pair if that's all there is.
        const min = Math.min(pair / 2, (row ? MIN_WINDOW.width : MIN_WINDOW.height) / splitPx);
        const move = (ev: PointerEvent) => {
          const delta = ((row ? ev.clientX : ev.clientY) - start) / splitPx;
          const a = Math.min(pair - min, Math.max(min, sizes[d.index - 1] + delta));
          const next = [...sizes];
          next[d.index - 1] = a;
          next[d.index] = pair - a;
          setLayoutSizes(d.path, next);
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
    >
      <div className={cx('rounded-full bg-line transition-colors group-hover:bg-accent', row ? 'h-8 w-1' : 'h-1 w-8')} />
    </div>
  );
}

/** Tabs to switch windows on narrow screens (design/09 §2.1). */
function WindowTabs({ ids }: { ids: string[] }) {
  const active = useWindows((s) => s.activeId);
  const windows = useWorkspace((s) => s.content.windows);
  const metas = useDatasets((s) => s.metas);
  return (
    <div role="tablist" aria-label="Chart windows" className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-2 py-1">
      {ids.map((id, i) => {
        const a = windows.find((w) => w.id === id);
        const s = a ? anchorOf(a) : null;
        const label = (s?.datasetId && metas[s.datasetId]?.symbol) || dataLabel(s?.data ?? null);
        return (
          <button
            key={id}
            role="tab"
            aria-selected={id === active}
            onClick={() => useWindows.getState().setActive(id)}
            className={cx('shrink-0 rounded-md px-2 py-1 text-xs font-medium', id === active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2')}
          >
            {i + 1}. {label}
          </button>
        );
      })}
    </div>
  );
}

export function LayoutView() {
  const container = useRef<HTMLDivElement>(null);
  const layout = useWorkspace((s) => s.content.layout);
  const windows = useWorkspace((s) => s.content.windows);
  const active = useWindows((s) => s.activeId);
  const maximised = useWindows((s) => s.maximised);
  const narrow = useSyncExternalStore(subscribeNarrow, () => matchMedia('(max-width: 767px)').matches, () => false);
  const ids = windowIds(layout);
  const several = ids.length > 1;

  // Undo can remove the active or maximised window: fall back to the first one.
  useEffect(() => {
    const w = useWindows.getState();
    if (!ids.includes(w.activeId) && ids.length) w.setActive(ids[0]);
    if (w.maximised && !ids.includes(w.maximised)) w.setMaximised(null);
  });

  const rects = new Map<string, Rect>();
  const dividers: Divider[] = [];
  const solo = narrow && several ? active : maximised && ids.includes(maximised) ? maximised : null;
  if (!solo) place(layout, { l: 0, t: 0, w: 1, h: 1 }, [], rects, dividers);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {narrow && several && <WindowTabs ids={ids} />}
      <div ref={container} className={cx('relative min-h-0 flex-1', several && 'm-1')}>
        {windows.map((w) => {
          const r = solo ? (w.id === solo ? { l: 0, t: 0, w: 1, h: 1 } : null) : rects.get(w.id);
          return (
            <div
              key={w.id}
              data-window={w.id}
              className={cx('absolute flex', several && 'p-0.5')}
              style={r ? { left: pct(r.l), top: pct(r.t), width: pct(r.w), height: pct(r.h) } : { display: 'none' }}
            >
              <WindowProvider id={w.id}>
                <ChartWindow several={several} />
              </WindowProvider>
            </div>
          );
        })}
        {dividers.map((d) => (
          <DividerHandle key={d.key} d={d} container={container} />
        ))}
      </div>
    </div>
  );
}
