'use client';

// The drawing toolbar on the left of the canvas (design/09 §8.1), shared by all windows: a tool
// applies to the window and pane clicked next. Lock, hide and delete act on the active window.

import { useState } from 'react';
import {
  Equal,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  Magnet,
  Minus,
  MousePointer2,
  MoveUpRight,
  Palette,
  Rows4,
  Ruler,
  SeparatorVertical,
  Slash,
  StickyNote,
  Trash2,
  Type,
} from 'lucide-react';
import { Button, Dialog, Popover, PopoverContent, PopoverTrigger, cx } from '@/components/ui';
import { DEFAULT_ANNOTATION_STYLE, SERIES_COLORS, isTextTool, type AnnotationStyle, type AnnotationTool } from '@/core/model/spec';
import { resolveColor } from '@/render/theme';
import { useDrawing } from '@/state/drawing';
import { usePrefs } from '@/state/prefs';
import { useWindows } from '@/state/windows';
import { useWorkspace } from '@/state/workspace';
import { useChartTheme } from '../workspace/hooks';
import { toggleMeasure } from '../workspace/engineRef';
import { chooseTool, confirmText, deleteAll, deleteSelected, setStyle, toggleHideAll, toggleLockAll } from './actions';

const TOOLS: { tool: AnnotationTool; label: string; icon: React.ReactNode }[] = [
  { tool: 'segment', label: 'Line segment', icon: <Slash className="size-[1rem]" /> },
  { tool: 'ray', label: 'Ray', icon: <MoveUpRight className="size-[1rem]" /> },
  { tool: 'hline', label: 'Horizontal line', icon: <Minus className="size-[1rem]" /> },
  { tool: 'vline', label: 'Vertical line', icon: <SeparatorVertical className="size-[1rem]" /> },
  { tool: 'channel', label: 'Price channel', icon: <Equal className="size-[1rem]" /> },
  { tool: 'fib', label: 'Fibonacci retracement', icon: <Rows4 className="size-[1rem]" /> },
  { tool: 'text', label: 'Text', icon: <Type className="size-[1rem]" /> },
  { tool: 'note', label: 'Note', icon: <StickyNote className="size-[1rem]" /> },
];

const COLORS = ['accent.1', ...SERIES_COLORS, 'up', 'down'];

function ToolButton({ label, active, onClick, children, disabled }: { label: string; active?: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'flex size-8 items-center justify-center rounded-md transition-colors disabled:opacity-40',
        active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

/** Colour, width and dash for the armed tool, or the selected drawing. */
function StyleButton() {
  const theme = useChartTheme();
  const tool = useDrawing((s) => s.tool);
  const selected = useDrawing((s) => s.selected);
  const drawStyles = usePrefs((s) => s.drawStyles);
  const annotation = useWorkspace((s) => (selected ? s.content.windows.find((w) => w.id === selected.windowId)?.annotations.find((a) => a.id === selected.id) : undefined));
  const style: AnnotationStyle = annotation?.style ?? (tool ? (drawStyles[tool] ?? DEFAULT_ANNOTATION_STYLE) : DEFAULT_ANNOTATION_STYLE);
  const target = annotation ? 'the selected drawing' : tool ? 'this tool' : null;
  const change = (patch: Partial<AnnotationStyle>) => setStyle(tool, { ...style, ...patch });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={target ? `Style of ${target}` : 'Style: pick a tool or select a drawing first'}
          aria-label="Drawing style"
          disabled={!target}
          className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-ink disabled:opacity-40"
        >
          <Palette className="size-[1rem]" style={{ color: target ? resolveColor(style.color, theme) : undefined }} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56">
        <div className="mb-2 text-xs font-medium text-muted">Style of {target}</div>
        <div className="grid grid-cols-4 gap-1.5">
          {COLORS.map((c) => (
            <button
              key={c}
              aria-label={`Colour ${c}`}
              onClick={() => change({ color: c })}
              className={cx('h-6 rounded-md border', style.color === c ? 'border-ink' : 'border-line')}
              style={{ backgroundColor: resolveColor(c, theme) }}
            />
          ))}
        </div>
        <div className="mt-3 flex gap-1">
          {([1, 2, 3, 4] as const).map((w) => (
            <Button key={w} size="sm" active={style.width === w} onClick={() => change({ width: w })}>
              {w}px
            </Button>
          ))}
        </div>
        <div className="mt-2 flex gap-1">
          {(['solid', 'dash', 'dot'] as const).map((d) => (
            <Button key={d} size="sm" active={style.dash === d} onClick={() => change({ dash: d })}>
              {d === 'solid' ? 'Solid' : d === 'dash' ? 'Dashed' : 'Dotted'}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Asks for the text of a new or edited text or note. */
export function TextDialog() {
  const edit = useDrawing((s) => s.textEdit);
  const note = edit?.pending?.tool === 'note';
  return (
    <Dialog
      open={!!edit}
      onOpenChange={(open) => {
        if (!open) useDrawing.getState().set({ textEdit: null });
      }}
      title={edit?.id ? 'Edit text' : note ? 'New note' : 'New text'}
      description="Leave it empty to remove it."
    >
      {/* Keyed, so each edit starts from its own text. */}
      {edit && <TextForm key={edit.id ?? JSON.stringify(edit.pending?.points)} initial={edit.initial} />}
    </Dialog>
  );
}

function TextForm({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        confirmText(text);
      }}
    >
      <input
        autoFocus
        aria-label="Text"
        value={text}
        maxLength={500}
        onChange={(e) => setText(e.target.value)}
        className="h-9 w-full rounded-lg border border-line bg-surface px-2 text-sm text-ink"
      />
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="outline" type="button" onClick={() => useDrawing.getState().set({ textEdit: null })}>
          Cancel
        </Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
}

export function DrawingToolbar() {
  const tool = useDrawing((s) => s.tool);
  const selected = useDrawing((s) => s.selected);
  const magnet = usePrefs((s) => s.magnet);
  const setMagnet = usePrefs((s) => s.setMagnet);
  const activeId = useWindows((s) => s.activeId);
  const measuring = useWindows((s) => s.byId[s.activeId]?.measuring ?? false);
  const hidden = useWindows((s) => s.byId[s.activeId]?.drawingsHidden ?? false);
  const drawings = useWorkspace((s) => s.content.windows.find((w) => w.id === activeId)?.annotations ?? []);
  const allLocked = drawings.length > 0 && drawings.every((a) => a.locked);
  return (
    <div role="toolbar" aria-label="Drawing tools" aria-orientation="vertical" className="hidden shrink-0 flex-col items-center gap-0.5 border-r border-line px-1 py-2 md:flex">
      <ToolButton label="Cursor (Esc)" active={!tool && !measuring} onClick={() => chooseTool(null)}>
        <MousePointer2 className="size-[1rem]" />
      </ToolButton>
      <ToolButton
        label={measuring ? 'Clear measurement (M)' : 'Measure: click two points (M)'}
        active={measuring}
        onClick={() => {
          chooseTool(null);
          toggleMeasure();
        }}
      >
        <Ruler className="size-[1rem]" />
      </ToolButton>
      <div className="my-1 h-px w-6 bg-line" />
      {TOOLS.map(({ tool: t, label, icon }) => (
        <ToolButton key={t} label={`${label}${isTextTool(t) ? '' : ': click the points'}`} active={tool === t} onClick={() => chooseTool(tool === t ? null : t)}>
          {icon}
        </ToolButton>
      ))}
      <div className="my-1 h-px w-6 bg-line" />
      <StyleButton />
      <ToolButton label={magnet ? 'Magnet on: points snap to open, high, low or close' : 'Magnet off'} active={magnet} onClick={() => setMagnet(!magnet)}>
        <Magnet className="size-[1rem]" />
      </ToolButton>
      <ToolButton label={allLocked ? 'Unlock all drawings in this window' : 'Lock all drawings in this window'} active={allLocked} onClick={() => toggleLockAll()} disabled={!drawings.length}>
        {allLocked ? <Lock className="size-[1rem]" /> : <LockOpen className="size-[1rem]" />}
      </ToolButton>
      <ToolButton label={hidden ? 'Show drawings in this window' : 'Hide drawings in this window'} active={hidden} onClick={() => toggleHideAll()} disabled={!drawings.length}>
        {hidden ? <EyeOff className="size-[1rem]" /> : <Eye className="size-[1rem]" />}
      </ToolButton>
      <ToolButton
        label={selected ? 'Delete the selected drawing (Delete)' : 'Delete all drawings in this window'}
        onClick={() => (selected ? deleteSelected() : deleteAll())}
        disabled={!drawings.length}
      >
        <Trash2 className="size-[1rem]" />
      </ToolButton>
    </div>
  );
}
