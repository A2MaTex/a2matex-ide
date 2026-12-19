/** Kiểu domain cho bản dùng thử riêng tư (Studio side). Xem implementation/private-sharing-client-api.md. */

export type PrivateSubmissionStatus = 'PENDING_SCAN' | 'READY_FOR_REVIEW' | 'APPROVED';
export type PrivateScanStatus = 'QUEUED' | 'RUNNING' | 'PASSED';
export type PrivateFailedScanStatus = 'FAILED_VALIDATION' | 'FAILED_COMPILATION' | 'ERROR';

export interface PrivateFinding {
  code: string;
  details?: unknown;
  message: string;
  nodeId?: string | null;
  severity: string;
}

export interface PrivateCurrentRelease {
  packageHash: string | null;
  publishedAt: string;
  releaseId: string;
  version: string;
}

export interface PrivateActiveBuild {
  createdAt: string;
  scanStatus: PrivateScanStatus;
  status: PrivateSubmissionStatus;
  submissionId: string;
}

export interface PrivateBuildFailure {
  code: string | null;
  submissionId: string;
}

export interface PrivateLastFailure {
  findings: PrivateFinding[];
  scanStatus: PrivateFailedScanStatus;
  submissionId: string;
}

export interface PrivateStatus {
  activeBuild: PrivateActiveBuild | null;
  buildFailure: PrivateBuildFailure | null;
  currentRelease: PrivateCurrentRelease | null;
  lastFailure: PrivateLastFailure | null;
}

/** Bốn trạng thái của nút Build (bảng mục 2.2). */
export type PrivateBuildPhase = 'idle' | 'building' | 'workflow-failed' | 'package-failed';

export interface PrivateBuildState {
  canBuild: boolean;
  phase: PrivateBuildPhase;
}

export function derivePrivateBuildState(status: PrivateStatus | null): PrivateBuildState {
  if (status?.activeBuild) return { canBuild: false, phase: 'building' };
  if (status?.lastFailure) return { canBuild: true, phase: 'workflow-failed' };
  if (status?.buildFailure) return { canBuild: true, phase: 'package-failed' };
  return { canBuild: true, phase: 'idle' };
}

export type InvitationStatus = 'PENDING';

export interface Invitation {
  createdAt: string;
  expiresAt: string;
  id: string;
  receiver: { username: string };
  startsAt: string;
  status: InvitationStatus;
}

export type PrivateEntitlementStatus = 'ACTIVE' | 'REVOKED';

export interface PrivateEntitlement {
  customer: { username: string };
  entitlementId: string;
  expiresAt: string | null;
  startsAt: string;
  status: PrivateEntitlementStatus;
}

export interface Paged<T> {
  items: T[];
  limit: number;
  page: number;
  totalItems: number;
  totalPages: number;
}
