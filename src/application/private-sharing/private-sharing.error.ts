export type PrivateSharingErrorCode =
  | 'PRIVATE_BUILD_ALREADY_RUNNING'
  | 'PRIVATE_DRAFT_VERSION_CONFLICT'
  | 'PRIVATE_ENTITLEMENT_ALREADY_REVOKED'
  | 'PRIVATE_ENTITLEMENT_NOT_FOUND'
  | 'PRIVATE_FORBIDDEN'
  | 'PRIVATE_INVALID_INPUT'
  | 'PRIVATE_INVALID_RESPONSE'
  | 'PRIVATE_INVITATION_ALREADY_ACCEPTED'
  | 'PRIVATE_INVITATION_NOT_FOUND'
  | 'PRIVATE_NETWORK_UNAVAILABLE'
  | 'PRIVATE_NO_RELEASE'
  | 'PRIVATE_PERIOD_INVALID'
  | 'PRIVATE_PRODUCT_NOT_FOUND'
  | 'PRIVATE_PROJECT_NOT_FOUND'
  | 'PRIVATE_RATE_LIMITED'
  | 'PRIVATE_RECEIVER_NOT_CUSTOMER'
  | 'PRIVATE_RECEIVER_NOT_FOUND'
  | 'PRIVATE_SELF_INVITE'
  | 'PRIVATE_SERVER_ERROR'
  | 'PRIVATE_SESSION_EXPIRED'
  | 'PRIVATE_TIMEOUT';

export interface PrivateSharingErrorDetails {
  /** Số phiên bản bản nháp đúng, có khi `PRIVATE_DRAFT_VERSION_CONFLICT`. */
  currentVersion?: number;
}

export class PrivateSharingError extends Error {
  readonly code: PrivateSharingErrorCode;
  readonly retryable: boolean;
  readonly details?: PrivateSharingErrorDetails;

  constructor(
    code: PrivateSharingErrorCode,
    message: string,
    retryable: boolean,
    details?: PrivateSharingErrorDetails,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.code = code;
    this.retryable = retryable;
    this.details = details;
    this.name = 'PrivateSharingError';
  }
}
