import {
  PrivateSharingError,
  type PrivateSharingClient,
  type PrivateSharingErrorCode,
} from '@application/private-sharing/private-sharing';
import type { HostResult } from '@infrastructure/electron/studio-host-api';

function unwrap<T>(result: HostResult<T, PrivateSharingErrorCode>): T {
  if (result.ok) return result.value;
  throw new PrivateSharingError(
    result.error.code,
    result.error.message,
    result.error.retryable,
    result.error.details,
  );
}

function unavailable() {
  return new PrivateSharingError(
    'PRIVATE_NETWORK_UNAVAILABLE',
    'Private sharing is only available in the desktop app.',
    false,
  );
}

function host() {
  if (!window.studioHost) throw unavailable();
  return window.studioHost.privateSharing;
}

function run<T>(operation: () => Promise<HostResult<T, PrivateSharingErrorCode>>): Promise<T> {
  try {
    return operation().then(unwrap);
  } catch (error) {
    return Promise.reject(error);
  }
}

export const hostPrivateSharingClient: PrivateSharingClient = {
  startBuild: (input) => run(() => host().startBuild(input)),
  getPrivateStatus: (projectId) => run(() => host().getStatus(projectId)),
  resolveProductId: (projectId) => run(() => host().resolveProductId(projectId)),
  sendInvitation: (input) => run(() => host().sendInvitation(input)),
  cancelInvitation: (invitationId) => run(() => host().cancelInvitation(invitationId)),
  listEntitlements: (input) => run(() => host().listEntitlements(input)),
  revokeEntitlement: (input) => run(() => host().revokeEntitlement(input)),
};
