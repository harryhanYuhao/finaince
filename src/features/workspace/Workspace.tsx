'use client';

import { useEffect } from 'react';
import { useDatasets } from '@/state/datasets';
import { useUi } from '@/state/ui';
import { AppBar } from '../toolbar/AppBar';
import { Headline } from '../toolbar/Headline';
import { RangeBar } from '../toolbar/RangeBar';
import { StatsStrip } from '../legend/StatsStrip';
import { SettingsDrawer } from '../settings/SettingsDrawer';
import { DataNotesDialog, DataProblem, DropOverlay, EmptyState, MappingDialog } from '../data-import/ImportUi';
import { ExportDialog } from '../export/ExportDialog';
import { MassiveDialog } from '../data-import/MassiveDialog';
import { MessageStack } from '../messages/Messages';
import { useActiveMeta, useThemeName } from './hooks';
import { useShortcuts } from './useShortcuts';
import { useFreshness } from './useFreshness';
import { enterChartTool } from '../workspaces/actions';
import { useWorkspace } from '@/state/workspace';
import { LayoutView } from './LayoutView';
import { DrawingToolbar, TextDialog } from '../drawing/DrawingToolbar';

export default function Workspace() {
  useThemeName();
  useShortcuts();
  const meta = useActiveMeta();
  const status = useDatasets((s) => s.status);
  const settingsOpen = useUi((s) => s.settingsOpen);
  const several = useWorkspace((s) => s.content.windows.length > 1);
  const dataProblem = useUi((s) => s.dataProblem);

  useFreshness(meta);

  useEffect(() => {
    void enterChartTool();
  }, []);

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <AppBar />
      <div className="flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          {meta ? (
            <>
              <div className="shrink-0 space-y-2 px-3 pb-2 pt-3 sm:px-4">
                <Headline />
                {/* With several windows each has its own time frame and interval in its header. */}
                {!several && <RangeBar />}
              </div>
              <div className="flex min-h-0 flex-1">
                <DrawingToolbar />
                <LayoutView />
              </div>
              <StatsStrip />
            </>
          ) : dataProblem ? (
            <DataProblem />
          ) : status === 'loading' ? (
            <div className="flex flex-1 items-center justify-center text-sm text-muted">Loading your data…</div>
          ) : (
            <EmptyState />
          )}
        </main>
        {meta && settingsOpen && (
          <div className="fixed inset-0 z-30 sm:static sm:inset-auto sm:z-auto">
            <SettingsDrawer />
          </div>
        )}
      </div>
      <DropOverlay />
      <MappingDialog />
      <DataNotesDialog />
      <ExportDialog />
      <MassiveDialog />
      <TextDialog />
      <MessageStack />
    </div>
  );
}

