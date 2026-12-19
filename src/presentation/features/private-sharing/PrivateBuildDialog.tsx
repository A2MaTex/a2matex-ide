import * as Dialog from '@radix-ui/react-dialog';
import { FlaskConical, Loader2, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';

import type { PrivateSharingClient } from '@application/private-sharing/private-sharing';
import { Button } from '@presentation/components/ui/button';
import { CopyButton } from '@presentation/features/private-sharing/CopyButton';
import { toast } from '@presentation/components/ui/toast-store';
import {
  PRIVATE_CHANGELOG_MAX,
  activeBuildLabel,
  buildPhaseLabel,
  errorGuidance,
  formatDateTime,
  shortHash,
} from '@presentation/features/private-sharing/private-build-presentation';
import { createPrivateBuildStore } from '@presentation/stores/private-build-store';

interface PrivateBuildDialogProps {
  client: PrivateSharingClient;
  blockedReason: string | null;
  onOpenChange(open: boolean): void;
  onSelectNode(nodeId: string): void;
  open: boolean;
  projectId: string | null;
  sourceDraftVersion: number | null;
}

export function PrivateBuildDialog({
  blockedReason,
  client,
  onOpenChange,
  onSelectNode,
  open,
  projectId,
  sourceDraftVersion,
}: PrivateBuildDialogProps) {
  const store = useMemo(() => createPrivateBuildStore(client), [client]);
  const status = useStore(store, (state) => state.status);
  const build = useStore(store, (state) => state.build);
  const loading = useStore(store, (state) => state.loading);
  const starting = useStore(store, (state) => state.starting);
  const error = useStore(store, (state) => state.error);
  const [changelog, setChangelog] = useState('');

  useEffect(() => {
    if (!open || !projectId) return;
    void store.getState().load(projectId);
    return () => store.getState().dispose();
  }, [open, projectId, store]);

  const building = build.phase === 'building';
  const canStart =
    Boolean(projectId) &&
    sourceDraftVersion !== null &&
    !blockedReason &&
    build.canBuild &&
    !starting &&
    !loading;

  const submit = async () => {
    if (!projectId || sourceDraftVersion === null) return;
    const trimmed = changelog.trim();
    const started = await store.getState().start({
      projectId,
      sourceDraftVersion,
      ...(trimmed ? { changelog: trimmed } : {}),
    });
    if (started) toast.success('Private build started');
  };

  const current = status?.currentRelease ?? null;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] flex w-[min(92vw,600px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-card text-sm shadow-2xl outline-none">
          <div className="flex items-start gap-3 p-6 pb-4">
            <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-cyan-400">
              <FlaskConical className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-lg font-semibold">Private build</Dialog.Title>
              <Dialog.Description className="mt-1 text-muted-foreground">
                Build a private test version of the cloud draft to share with invited testers.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button size="icon" variant="ghost" aria-label="Close private build">
                <X />
              </Button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 text-xs">
            <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2">
              <dt className="text-muted-foreground">Status</dt>
              <dd
                className="flex items-center gap-2 font-medium"
                data-testid="build-phase"
                aria-live="polite"
              >
                {building ? <Loader2 className="size-4 animate-spin" /> : null}
                {buildPhaseLabel(build.phase)}
                {status?.activeBuild ? (
                  <span className="font-normal text-muted-foreground">
                    · {activeBuildLabel(status.activeBuild)} (started{' '}
                    {formatDateTime(status.activeBuild.createdAt)})
                  </span>
                ) : null}
              </dd>
              {current ? (
                <>
                  <dt className="text-muted-foreground">Version</dt>
                  <dd className="font-mono">{current.version}</dd>
                  <dt className="text-muted-foreground">Published</dt>
                  <dd className="tabular-nums">{formatDateTime(current.publishedAt)}</dd>
                  <dt className="text-muted-foreground">Package hash</dt>
                  <dd
                    className="flex items-center gap-1 font-mono"
                    title={current.packageHash ?? undefined}
                  >
                    {shortHash(current.packageHash)}
                    {current.packageHash ? (
                      <CopyButton label="package hash" value={current.packageHash} />
                    ) : null}
                  </dd>
                </>
              ) : (
                <>
                  <dt className="text-muted-foreground">Version</dt>
                  <dd className="text-muted-foreground">
                    {loading ? 'Loading…' : 'No private version has been published yet.'}
                  </dd>
                </>
              )}
            </dl>

            {build.phase === 'workflow-failed' && status?.lastFailure ? (
              <div className="mt-4" role="alert">
                <p className="text-destructive">
                  The workflow has errors (
                  {status.lastFailure.scanStatus.toLowerCase().replaceAll('_', ' ')}).
                  {status.lastFailure.scanStatus === 'ERROR'
                    ? ' The scan failed on the server — try building again.'
                    : ' Fix them, sync, and build again.'}
                </p>
                {status.lastFailure.findings.length > 0 ? (
                  <ul className="mt-2 max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">
                    {status.lastFailure.findings.map((finding, index) => (
                      <li key={`${finding.code}:${finding.nodeId ?? ''}:${index}`}>
                        <button
                          type="button"
                          disabled={!finding.nodeId}
                          onClick={() => {
                            if (finding.nodeId) {
                              onSelectNode(finding.nodeId);
                              onOpenChange(false);
                            }
                          }}
                          className="w-full px-3 py-2 text-left enabled:hover:bg-accent disabled:cursor-default"
                        >
                          <span className="font-mono text-muted-foreground">
                            {finding.severity} · {finding.code}
                          </span>
                          <span className="block">{finding.message}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {build.phase === 'package-failed' ? (
              <p className="mt-4 text-warning" role="alert">
                Packaging failed. Your workflow is fine — please try again.
                {status?.buildFailure?.code ? ` (${status.buildFailure.code})` : ''}
              </p>
            ) : null}

            {error ? (
              <p role="alert" className="mt-4 flex items-start gap-2 text-warning">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                {errorGuidance(error)}
              </p>
            ) : null}

            <div className="mt-5">
              <div className="flex items-baseline justify-between gap-3 mb-1">
                <label htmlFor="build-changelog" className="text-muted-foreground">
                  Changelog <span className="opacity-70">(optional)</span>
                </label>
                <span className="tabular-nums text-muted-foreground">
                  {changelog.length.toLocaleString()} / {PRIVATE_CHANGELOG_MAX.toLocaleString()}
                </span>
              </div>
              <textarea
                id="build-changelog"
                value={changelog}
                onChange={(event) => setChangelog(event.target.value)}
                maxLength={PRIVATE_CHANGELOG_MAX}
                rows={3}
                placeholder="Describe what changed"
                disabled={building || starting}
                className="mt-1 max-h-40 min-h-20 w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground/70 focus:border-primary disabled:opacity-60"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-6 py-4">
            <p
              className="text-muted-foreground text-xs"
              data-testid={blockedReason ? 'build-blocked' : undefined}
            >
              {blockedReason ??
                (sourceDraftVersion !== null
                  ? `Builds from cloud draft v${sourceDraftVersion}.`
                  : '')}
            </p>
            <div className="flex gap-2">
              <Dialog.Close asChild>
                <Button type="button" variant="ghost">
                  Close
                </Button>
              </Dialog.Close>
              <Button type="button" onClick={() => void submit()} disabled={!canStart}>
                {starting ? 'Starting…' : building ? 'Building…' : 'Start build'}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
