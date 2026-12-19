import type { PrivateStoreError } from '@presentation/stores/private-build-store';
import type { PrivateBuildPhase, PrivateStatus } from '@domain/private-sharing/private-sharing';

export const PRIVATE_CHANGELOG_MAX = 2000;

export function buildPhaseLabel(phase: PrivateBuildPhase) {
  return {
    idle: 'Ready',
    building: 'Building',
    'workflow-failed': 'Workflow has errors',
    'package-failed': 'Packaging failed',
  }[phase];
}

export function activeBuildLabel(status: PrivateStatus['activeBuild']) {
  if (!status) return null;
  if (status.status === 'PENDING_SCAN') {
    return status.scanStatus === 'RUNNING' ? 'Scanning workflow…' : 'Queued for scanning…';
  }
  return 'Packaging the private build…';
}

/** `datetime-local` (giờ máy) → ISO 8601 có offset (UTC `Z`). Trả null nếu trống/sai. */
export function localInputToIso(value: string) {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export function isoToLocalInput(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function formatDateTime(value: string | Date | null, fallback = '—') {
  if (value === null) return fallback;
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return fallback;
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

export function localInputToText(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]} ${match[4]}:${match[5]}` : '';
}

export function textToLocalInput(text: string) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return '';
  const [day, month, year, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(year, month - 1, day, hour, minute);
  const valid =
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    hour < 24 &&
    minute < 60;
  return valid ? isoToLocalInput(date) : '';
}

export const REVOKE_REASON_MAX = 500;

export function shortHash(hash: string | null) {
  return hash ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : '—';
}

export function buildBlockedReason(input: {
  authenticated?: boolean;
  dirty: boolean;
  draftVersion: number | null;
  remoteProjectId: string | null;
  syncStatus: string;
}) {
  if (!input.remoteProjectId)
    return 'Sync this project to the cloud before building a private version.';
  if (input.dirty) return 'Save your changes, then Sync, before building a private version.';
  if (input.syncStatus !== 'synced' || input.draftVersion === null) {
    return input.syncStatus === 'remote-ahead'
      ? 'The cloud draft is newer. Update from cloud, then build.'
      : 'Sync the latest local changes to the cloud before building a private version.';
  }
  return null;
}

export function errorGuidance(error: PrivateStoreError) {
  switch (error.code) {
    case 'PRIVATE_BUILD_ALREADY_RUNNING':
      return 'A private build is already running for this product. Showing its progress.';
    case 'PRIVATE_DRAFT_VERSION_CONFLICT':
      return `The cloud draft changed${
        error.currentVersion === undefined ? '' : ` (now v${error.currentVersion})`
      }. Sync the project again, then retry.`;
    case 'PRIVATE_NO_RELEASE':
      return 'Build a private version first — there is nothing to share yet.';
    case 'PRIVATE_RECEIVER_NOT_FOUND':
      return 'No account uses this email. Ask the tester to sign up first, then invite them.';
    case 'PRIVATE_RECEIVER_NOT_CUSTOMER':
      return 'This account cannot receive private builds because it is not an active customer account.';
    case 'PRIVATE_SELF_INVITE':
      return 'You already own this product, so you can open its private build without an invitation.';
    case 'PRIVATE_PERIOD_INVALID':
      return 'Choose an end time that is after the start time and in the future.';
    case 'PRIVATE_RATE_LIMITED':
      return 'You reached the limit of 20 invitations per hour. Try again later.';
    case 'PRIVATE_INVITATION_ALREADY_ACCEPTED':
      return 'This invitation was already accepted. Revoke the tester’s access below instead.';
    case 'PRIVATE_ENTITLEMENT_ALREADY_REVOKED':
      return 'This access was already revoked.';
    case 'PRIVATE_FORBIDDEN':
      return 'You do not have permission to build private versions. Ask the backend team to check permissions.';
    case 'PRIVATE_SESSION_EXPIRED':
      return 'Your session expired. Sign in again.';
    default:
      return error.message;
  }
}
