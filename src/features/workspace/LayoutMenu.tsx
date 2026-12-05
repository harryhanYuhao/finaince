'use client';

// The Layout button in the chart bar (design/09 §2): split the active window or pick a preset.

import { Columns2, LayoutGrid, PanelsTopLeft, Rows2, Square } from 'lucide-react';
import { IconButton, Popover, PopoverContent, PopoverTrigger, cx } from '@/components/ui';
import { MAX_WINDOWS, PRESET_SLOTS, type LayoutPreset } from '@/core/model/layout';
import { useWindows } from '@/state/windows';
import { useWorkspace } from '@/state/workspace';
import { applyPreset, canSplit, splitWindow } from './windowActions';

const PRESETS: { preset: LayoutPreset; label: string; icon: React.ReactNode }[] = [
  { preset: 'single', label: 'One window', icon: <Square className="size-[1rem]" /> },
  { preset: 'row', label: 'Two side by side', icon: <Columns2 className="size-[1rem]" /> },
  { preset: 'column', label: 'Two stacked', icon: <Rows2 className="size-[1rem]" /> },
  { preset: 'grid', label: 'Two by two', icon: <LayoutGrid className="size-[1rem]" /> },
];

export function LayoutMenu({ disabled }: { disabled?: boolean }) {
  const count = useWorkspace((s) => s.content.windows.length);
  useWindows((s) => s.activeId);
  useWindows((s) => s.byId[s.activeId]?.size); // split limits follow the active window's size
  const right = canSplit('row');
  const down = canSplit('column');
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton label="Layout: split the chart into windows" disabled={disabled}>
          <PanelsTopLeft className="size-[1rem]" />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1.5">
        <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-muted">Split the active window</div>
        {(
          [
            ['row', 'Split right', <Columns2 key="r" className="size-[0.875rem]" />, right],
            ['column', 'Split down', <Rows2 key="d" className="size-[0.875rem]" />, down],
          ] as const
        ).map(([dir, label, icon, check]) => (
          <button
            key={dir}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface-2 disabled:opacity-40 disabled:hover:bg-transparent"
            disabled={!check.ok}
            title={check.reason}
            onClick={() => splitWindow(dir)}
          >
            {icon}
            {label}
          </button>
        ))}
        <p className="px-2 pb-1 text-xs text-muted">The new window copies the active one, with its crosshair linked.</p>
        <div className="my-1 h-px bg-line" />
        <div className="px-2 pb-1 pt-1 text-xs font-medium text-muted">Arrange · {count} of {MAX_WINDOWS} windows</div>
        <div className="grid grid-cols-4 gap-1 px-1 pb-1">
          {PRESETS.map(({ preset, label, icon }) => {
            const fits = preset === 'single' || count <= PRESET_SLOTS[preset];
            return (
              <button
                key={preset}
                title={fits ? label : `${label}: close windows first`}
                aria-label={label}
                disabled={!fits}
                onClick={() => applyPreset(preset)}
                className={cx('flex h-9 items-center justify-center rounded-lg border border-line hover:bg-surface-2 disabled:opacity-40 disabled:hover:bg-transparent')}
              >
                {icon}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
