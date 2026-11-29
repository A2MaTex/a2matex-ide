import { ArrowLeft, CloudUpload, GitMerge, Save, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useStore } from 'zustand';

import type { WorkflowMergeDecision } from '@domain/project/workflow-merge.types';
import URL from '@app/constants/url';
import { hostProjectCloudClient } from '@infrastructure/electron/host-project-cloud-client';
import { Button } from '@presentation/components/ui/button';
import { toast } from '@presentation/components/ui/toast-store';
import { MergeChangeView } from '@presentation/features/project-merge/MergeChangeView';
import { MergeGraphPreview } from '@presentation/features/project-merge/MergeGraphPreview';
import { MergeSidebar } from '@presentation/features/project-merge/MergeSidebar';
import { useProjectStore } from '@presentation/features/project-session/use-project-store';
import { createProjectMergeStore } from '@presentation/stores/project-merge-store';
import { cn } from '@shared/utils/cn';

type MergeView = 'changes' | 'graph';

export function ProjectMergePage() {
  const { localId, sessionId } = useParams();
  const navigate = useNavigate();
  const openProject = useProjectStore((state) => state.open);
  const [mergeStore] = useState(() => createProjectMergeStore(hostProjectCloudClient));
  const session = useStore(mergeStore, (state) => state.session);
  const status = useStore(mergeStore, (state) => state.status);
  const error = useStore(mergeStore, (state) => state.error);
  const load = useStore(mergeStore, (state) => state.load);
  const resolve = useStore(mergeStore, (state) => state.resolve);
  const saveLocal = useStore(mergeStore, (state) => state.saveLocal);
  const sync = useStore(mergeStore, (state) => state.sync);
  const cancel = useStore(mergeStore, (state) => state.cancel);
  const [view, setView] = useState<MergeView>('changes');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (sessionId) void load(sessionId);
  }, [load, sessionId]);

  const effectiveSelectedId =
    selectedId && session?.conflicts.some((conflict) => conflict.id === selectedId)
      ? selectedId
      : (session?.conflicts.find((conflict) => conflict.resolution === null)?.id ??
        session?.conflicts[0]?.id ??
        null);
  const selected = useMemo(
    () => session?.conflicts.find((conflict) => conflict.id === effectiveSelectedId) ?? null,
    [effectiveSelectedId, session],
  );
  const busy = status !== 'idle';
  const workspace = localId ? URL.MainWorkflowHome.replace(':projectId', localId) : URL.ProjectHome;

  const resolveSelected = async (decision: WorkflowMergeDecision | null) => {
    if (!selected) return;
    await resolve({ conflictId: selected.id, decision });
  };

  const saveMerged = async () => {
    if (!(await saveLocal())) {
      toast.error('Merged workflow was not saved', {
        description: mergeStore.getState().error ?? 'Resolve every conflict and validation error.',
      });
      return;
    }
    if (localId) await openProject(localId);
    toast.success('Merged workflow saved locally', {
      description: 'Cloud has not been changed yet.',
    });
  };

  const syncMerged = async () => {
    if (!(await sync())) {
      toast.error('Merged workflow was not synced', {
        description: mergeStore.getState().error ?? 'Cloud may have changed. Review the session.',
      });
      return;
    }
    if (localId) await openProject(localId);
    toast.success('Merged workflow synced to cloud');
    navigate(workspace, { replace: true });
  };

  const cancelMerge = async () => {
    if (
      !window.confirm('Cancel this merge session? Local and cloud workflows will not be changed.')
    ) {
      return;
    }
    if (await cancel()) navigate(workspace, { replace: true });
  };

  if (!session) {
    return (
      <div className="grid h-full min-h-96 place-items-center p-8 text-center">
        <div>
          <GitMerge className="mx-auto size-8 text-primary" />
          <p className="mt-4 text-sm">
            {status === 'loading' ? 'Loading merge session…' : 'Merge session unavailable'}
          </p>
          {error ? <p className="mt-2 max-w-lg text-xs text-destructive">{error}</p> : null}
          <Button className="mt-5" variant="outline" onClick={() => navigate(workspace)}>
            <ArrowLeft /> Back to workspace
          </Button>
        </div>
      </div>
    );
  }

  if (localId && session.localId !== localId) {
    return (
      <div
        role="alert"
        className="m-8 rounded-lg border border-destructive/40 bg-destructive/10 p-5 text-sm text-destructive"
      >
        This merge session does not belong to the project in the URL.
      </div>
    );
  }

  const canSave =
    session.status === 'ready' && session.unresolvedConflictCount === 0 && session.valid;
  const canSync = session.status === 'saved-local';
  const stale = session.status === 'stale';

  return (
    <div className="flex h-full min-h-130 flex-col overflow-hidden bg-background">
      <header className="shrink-0 border-b border-border bg-panel px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              size="icon"
              variant="ghost"
              aria-label="Back to workspace"
              onClick={() => navigate(workspace)}
            >
              <ArrowLeft />
            </Button>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold">Resolve sync conflicts</h1>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Project: {session.mergedMetadata.name}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[10px] font-semibold uppercase tracking-wider">
            <span className="rounded bg-success/15 px-2 py-1 text-success">
              {session.autoMergedChangeCount} auto-merged
            </span>
            <span className="rounded bg-warning/15 px-2 py-1 text-warning">
              {session.unresolvedConflictCount} unresolved
            </span>
            <span className="rounded bg-secondary px-2 py-1 text-secondary-foreground">
              {session.status}
            </span>
          </div>
        </div>
      </header>

      {stale ? (
        <div
          role="alert"
          className="shrink-0 border-b border-warning/40 bg-warning/10 px-5 py-3 text-xs text-warning"
        >
          Cloud or local state changed after review. This session is stale and cannot be uploaded.
          Return to the workspace and Sync again to create a rebased session.
        </div>
      ) : null}
      {error ? (
        <div
          role="alert"
          className="shrink-0 border-b border-destructive/40 bg-destructive/10 px-5 py-3 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}
      {session.diagnostics.length > 0 ? (
        <div
          role="alert"
          className="shrink-0 border-b border-destructive/40 bg-destructive/10 px-5 py-3 text-xs text-destructive"
        >
          Result is invalid: {session.diagnostics[0]?.message}
        </div>
      ) : null}

      <div
        className="flex shrink-0 gap-1 bg-panel px-4 pt-2 text-sm"
        role="tablist"
        aria-label="Merge views"
      >
        {(['changes', 'graph'] as const).map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={view === item}
            onClick={() => setView(item)}
            className={cn(
              'rounded-t-md border-b-2 px-4 py-2 text-xs font-medium capitalize outline-none focus-visible:ring-2 focus-visible:ring-ring',
              view === item
                ? 'border-primary bg-accent/40 text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {item === 'graph' ? 'Graph preview' : 'Changes'}
          </button>
        ))}
      </div>

      <main className="min-h-0 flex-1">
        {view === 'changes' ? (
          <div className="grid h-full min-h-0 grid-cols-[minmax(15rem,22rem)_1fr] max-lg:grid-cols-1 max-lg:grid-rows-[14rem_1fr]">
            <MergeSidebar
              conflicts={session.conflicts}
              selectedId={effectiveSelectedId}
              onSelect={setSelectedId}
            />
            <MergeChangeView
              key={selected?.id ?? 'no-conflict'}
              busy={busy}
              cloudLabel={`Cloud`}
              conflict={selected}
              decision={selected ? session.decisions[selected.id] : undefined}
              localLabel={`Local`}
              onResolve={resolveSelected}
            />
          </div>
        ) : (
          <MergeGraphPreview session={session} />
        )}
      </main>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-panel px-5 py-3">
        <div className="flex gap-2">
          <Button
            variant="ghost"
            disabled={busy || session.status === 'completed'}
            onClick={() => void cancelMerge()}
          >
            <X /> Cancel merge
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => navigate(workspace)}>
            Resume later
          </Button>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">
            {session.unresolvedConflictCount > 0
              ? `${session.unresolvedConflictCount} conflict(s) unresolved`
              : session.valid
                ? 'Result is valid'
                : 'Result validation failed'}
          </span>
          <Button variant="secondary" disabled={busy || !canSave} onClick={() => void saveMerged()}>
            <Save /> {status === 'saving-local' ? 'Saving…' : 'Save merged locally'}
          </Button>
          <Button disabled={busy || !canSync} onClick={() => void syncMerged()}>
            <CloudUpload /> {status === 'syncing' ? 'Syncing…' : 'Sync merged workflow'}
          </Button>
        </div>
      </footer>
    </div>
  );
}
