import * as Dialog from '@radix-ui/react-dialog';
import { Loader2, TriangleAlert, UserX, Users, X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useStore } from 'zustand';

import type { PrivateSharingClient } from '@application/private-sharing/private-sharing';
import { Button } from '@presentation/components/ui/button';
import { DateTimeField } from '@presentation/features/private-sharing/DateTimeField';
import { toast } from '@presentation/components/ui/toast-store';
import {
  REVOKE_REASON_MAX,
  errorGuidance,
  formatDateTime,
  isoToLocalInput,
  localInputToIso,
} from '@presentation/features/private-sharing/private-build-presentation';
import { createPrivateSharingStore } from '@presentation/stores/private-sharing-store';

interface PrivateSharingDialogProps {
  client: PrivateSharingClient;
  onOpenChange(open: boolean): void;
  open: boolean;
  projectId: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const inputClass =
  'mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground/70 focus:border-primary disabled:opacity-60';

export function PrivateSharingDialog({
  client,
  onOpenChange,
  open,
  projectId,
}: PrivateSharingDialogProps) {
  const store = useMemo(() => createPrivateSharingStore(client), [client]);
  const productId = useStore(store, (state) => state.productId);
  const noProduct = useStore(store, (state) => state.noProduct);
  const resolving = useStore(store, (state) => state.resolving);
  const invitations = useStore(store, (state) => state.invitations);
  const entitlements = useStore(store, (state) => state.entitlements);
  const loadingEntitlements = useStore(store, (state) => state.loadingEntitlements);
  const submitting = useStore(store, (state) => state.submitting);
  const busyId = useStore(store, (state) => state.busyId);
  const error = useStore(store, (state) => state.error);

  const [email, setEmail] = useState('');
  const [startsAt, setStartsAt] = useState(() => isoToLocalInput(new Date()));
  const [expiresAt, setExpiresAt] = useState(() =>
    isoToLocalInput(new Date(Date.now() + 30 * DAY_MS)),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!open || !projectId) return;
    void store.getState().init(projectId);
    return () => store.getState().dispose();
  }, [open, projectId, store]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const start = localInputToIso(startsAt);
    const end = localInputToIso(expiresAt);
    if (!start || !end) return setFormError('Choose both a start and an end time.');
    if (Date.parse(end) <= Date.parse(start) || Date.parse(end) <= Date.now()) {
      return setFormError(errorGuidance({ code: 'PRIVATE_PERIOD_INVALID', message: '' }));
    }
    const result = await store
      .getState()
      .invite({ email: email.trim(), startsAt: start, expiresAt: end });
    if (result === 'created') {
      toast.success('Invitation sent');
      setEmail('');
    } else if (result === 'existing') {
      toast.info('A pending invitation already exists', {
        description: 'The existing invitation was kept; no second one was created.',
      });
    }
  };

  const confirmRevoke = async (entitlementId: string) => {
    if (await store.getState().revoke({ entitlementId, reason })) {
      toast.success('Access revoked');
      setRevoking(null);
      setReason('');
    }
  };

  const cancelInvitation = async (invitationId: string) => {
    if (await store.getState().cancelInvitation(invitationId))
      toast.success('Invitation cancelled');
  };

  const ready = Boolean(productId);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] flex w-[min(94vw,680px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-card text-sm shadow-2xl outline-none">
          <div className="flex items-start gap-3 p-6 pb-4">
            <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-cyan-400">
              <Users className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-lg font-semibold">Private sharing</Dialog.Title>
              <Dialog.Description className="mt-1 text-muted-foreground">
                Invite testers to the current private build and manage who has access.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button size="icon" variant="ghost" aria-label="Close private sharing">
                <X />
              </Button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
            {resolving ? (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Looking up the product…
              </p>
            ) : null}
            {noProduct ? (
              <p className="text-muted-foreground">
                This project has no product yet. Build a private version first, then come back to
                invite testers.
              </p>
            ) : null}

            {error ? (
              <p role="alert" className="mt-4 flex items-start gap-2 text-warning">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                {errorGuidance(error)}
              </p>
            ) : null}

            {ready ? (
              <>
                <form onSubmit={submit}>
                  <h3 className="font-medium">Invite a tester</h3>
                  <label htmlFor="invite-email" className="mt-3 block text-muted-foreground">
                    Email
                  </label>
                  <input
                    id="invite-email"
                    type="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    maxLength={320}
                    disabled={submitting}
                    placeholder="tester@example.com"
                    className={inputClass}
                  />
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <DateTimeField
                      id="invite-starts"
                      label="Access starts"
                      value={startsAt}
                      onChange={setStartsAt}
                      disabled={submitting}
                    />
                    <DateTimeField
                      id="invite-expires"
                      label="Access ends"
                      value={expiresAt}
                      onChange={setExpiresAt}
                      disabled={submitting}
                    />
                  </div>
                  <p className="mt-2 text-muted-foreground text-xs">
                    Both times are fixed when you send. If the tester accepts late, they lose the
                    time already passed. Limit: 20 invitations per hour.
                  </p>
                  {formError ? (
                    <p role="alert" className="mt-2 text-destructive">
                      {formError}
                    </p>
                  ) : null}
                  <div className="mt-4 flex justify-end">
                    <Button type="submit" disabled={submitting || !email.trim()}>
                      {submitting ? 'Sending…' : 'Send invitation'}
                    </Button>
                  </div>
                </form>

                <section className="mt-6" aria-label="Invitations sent this session">
                  <h3 className="font-medium">Pending invitations</h3>
                  {invitations.length === 0 ? (
                    <p className="mt-2 text-muted-foreground text-xs">
                      Invitations you send now appear here so you can cancel them. Studio cannot
                      list older pending invitations.
                    </p>
                  ) : (
                    <ul className="mt-2 divide-y divide-border rounded-md border border-border">
                      {invitations.map((invitation) => (
                        <li
                          key={invitation.id}
                          className="flex items-center justify-between gap-3 px-3 py-2"
                        >
                          <span className="min-w-0">
                            <span className="font-medium">{invitation.receiver.username}</span>
                            <span className="block tabular-nums text-muted-foreground">
                              {formatDateTime(invitation.startsAt)} →{' '}
                              {formatDateTime(invitation.expiresAt, 'No expiry')}
                            </span>
                          </span>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-sm"
                            disabled={busyId === invitation.id}
                            onClick={() => void cancelInvitation(invitation.id)}
                            aria-label={`Cancel invitation for ${invitation.receiver.username}`}
                          >
                            Cancel
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="mt-6" aria-label="Testers with access">
                  <h3 className="font-medium">Testers with access</h3>
                  {loadingEntitlements && !entitlements ? (
                    <p className="mt-2 text-muted-foreground">Loading…</p>
                  ) : entitlements && entitlements.items.length === 0 ? (
                    <p className="mt-2 text-muted-foreground">No testers have accepted yet.</p>
                  ) : (
                    <ul className="mt-2 divide-y divide-border rounded-md border border-border">
                      {entitlements?.items.map((item) => (
                        <li key={item.entitlementId} className="px-3 py-2">
                          <div className="flex items-center justify-between gap-3">
                            <span className="min-w-0">
                              <span className="font-medium">{item.customer.username}</span>
                              <span
                                className={`ml-2 text-xs px-2 py-0.5 rounded-full ${
                                  item.status === 'ACTIVE'
                                    ? 'text-success bg-green-200/10'
                                    : 'text-muted-foreground'
                                }`}
                              >
                                {item.status === 'ACTIVE' ? 'Active' : 'Revoked'}
                              </span>
                              <span className="block tabular-nums text-muted-foreground text-xs mt-1">
                                {formatDateTime(item.startsAt)} -{' '}
                                {formatDateTime(item.expiresAt, 'No expiry')}
                              </span>
                            </span>
                            {item.status === 'ACTIVE' ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="text-sm text-destructive hover:bg-destructive/10 hover:text-destructive"
                                disabled={busyId === item.entitlementId}
                                onClick={() => {
                                  setRevoking(item.entitlementId);
                                  setReason('');
                                }}
                                aria-label={`Revoke access for ${item.customer.username}`}
                              >
                                <UserX /> Revoke
                              </Button>
                            ) : null}
                          </div>
                          {revoking === item.entitlementId ? (
                            <div className="mt-2">
                              <label htmlFor="revoke-reason" className="text-muted-foreground">
                                Reason (required, recorded in the audit log)
                              </label>
                              <textarea
                                id="revoke-reason"
                                value={reason}
                                onChange={(event) => setReason(event.target.value)}
                                maxLength={REVOKE_REASON_MAX}
                                rows={2}
                                className="mt-1 w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                              />
                              <p className="mt-1 text-muted-foreground">
                                Revoking blocks new sessions and package downloads and removes the
                                private build from their library. A session already running
                                continues until its ticket expires.
                              </p>
                              <div className="mt-2 flex justify-end gap-2">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="text-sm"
                                  onClick={() => setRevoking(null)}
                                >
                                  Keep access
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="text-sm text-destructive hover:bg-destructive/10 hover:text-destructive"
                                  disabled={!reason.trim() || busyId === item.entitlementId}
                                  onClick={() => void confirmRevoke(item.entitlementId)}
                                >
                                  Confirm revoke
                                </Button>
                              </div>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                  {entitlements && entitlements.totalPages > 1 ? (
                    <div className="mt-2 flex items-center justify-end gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-sm"
                        disabled={loadingEntitlements || entitlements.page <= 1}
                        onClick={() =>
                          void store.getState().loadEntitlements(entitlements.page - 1)
                        }
                      >
                        Previous
                      </Button>
                      <span>
                        Page {entitlements.page} of {entitlements.totalPages}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-sm"
                        disabled={
                          loadingEntitlements || entitlements.page >= entitlements.totalPages
                        }
                        onClick={() =>
                          void store.getState().loadEntitlements(entitlements.page + 1)
                        }
                      >
                        Next
                      </Button>
                    </div>
                  ) : null}
                </section>
              </>
            ) : null}
          </div>

          <div className="flex justify-end border-t border-border px-6 py-4">
            <Dialog.Close asChild>
              <Button type="button" variant="ghost">
                Close
              </Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
