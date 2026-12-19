import axios from 'axios';
import { z } from 'zod';

import {
  PrivateSharingError,
  type PrivateSharingGateway,
} from '@application/private-sharing/private-sharing';
import request from '@electron/main/api/request';

const timestamp = z.string().datetime({ offset: true });
const uuid = z.string().uuid();
const envelope = <T extends z.ZodType>(data: T) =>
  z.object({ data, statusCode: z.number().int() }).strict();
const nullable = <T extends z.ZodType>(schema: T) =>
  schema.nullish().transform((value) => value ?? null);

const findingSchema = z
  .object({
    code: z.string(),
    details: z.unknown().optional(),
    message: z.string(),
    nodeId: z.string().nullish(),
    severity: z.string(),
  })
  .loose();

const statusSchema = z
  .object({
    activeBuild: nullable(
      z
        .object({
          createdAt: timestamp,
          scanStatus: z.enum(['QUEUED', 'RUNNING', 'PASSED']),
          status: z.enum(['PENDING_SCAN', 'READY_FOR_REVIEW', 'APPROVED']),
          submissionId: uuid,
        })
        .strict(),
    ),
    buildFailure: nullable(z.object({ code: nullable(z.string()), submissionId: uuid }).strict()),
    // Tên khoá trên dây do backend quy định; đổi sang `currentRelease` ở transform bên dưới.
    currentBeta: nullable(
      z
        .object({
          packageHash: nullable(z.string().regex(/^[0-9a-f]{64}$/)),
          publishedAt: timestamp,
          releaseId: uuid,
          version: z.string(),
        })
        .strict(),
    ),
    lastFailure: nullable(
      z
        .object({
          findings: z.array(findingSchema),
          scanStatus: z.enum(['FAILED_VALIDATION', 'FAILED_COMPILATION', 'ERROR']),
          submissionId: uuid,
        })
        .strict(),
    ),
  })
  .strict()
  .transform(({ currentBeta, ...rest }) => ({ ...rest, currentRelease: currentBeta }));

const invitationSchema = z
  .object({
    createdAt: timestamp,
    expiresAt: timestamp,
    id: uuid,
    receiver: z.object({ username: z.string() }).strict(),
    startsAt: timestamp,
    status: z.literal('PENDING'),
  })
  .strict();

const entitlementSchema = z
  .object({
    customer: z.object({ username: z.string() }).strict(),
    entitlementId: uuid,
    expiresAt: timestamp.nullable(),
    startsAt: timestamp,
    status: z.enum(['ACTIVE', 'REVOKED']),
  })
  .strict();

const entitlementPageSchema = z
  .object({
    items: z.array(entitlementSchema),
    limit: z.number().int().positive(),
    page: z.number().int().positive(),
    totalItems: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
  })
  .strict();

const productPageEnvelope = envelope(
  z
    .object({
      items: z.array(z.object({ id: uuid, project: z.object({ id: uuid }).loose() }).loose()),
      totalPages: z.number().int().nonnegative(),
    })
    .loose(),
);
const buildEnvelope = envelope(z.object({ id: uuid }).strict());
const statusEnvelope = envelope(statusSchema);
const invitationEnvelope = envelope(invitationSchema);
const entitlementPageEnvelope = envelope(entitlementPageSchema);

const bearer = (accessToken: string) => ({ Authorization: `Bearer ${accessToken}` });
const seg = encodeURIComponent;

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new PrivateSharingError(
      'PRIVATE_INVALID_RESPONSE',
      'The private sharing service returned an invalid response.',
      true,
      undefined,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

/** `message` là chuỗi `Error.*`, hoặc mảng khi 422 validate → chuỗi rỗng. */
function responseMessage(data: unknown) {
  if (!data || typeof data !== 'object') return '';
  const message = Reflect.get(data, 'message');
  return typeof message === 'string' ? message : '';
}

function responseCurrentVersion(data: unknown) {
  if (!data || typeof data !== 'object') return undefined;
  const details = Reflect.get(data, 'details');
  if (!details || typeof details !== 'object') return undefined;
  const version = Reflect.get(details, 'currentVersion');
  return typeof version === 'number' && Number.isSafeInteger(version) ? version : undefined;
}

const KNOWN_ERRORS: Record<string, [ConstructorParameters<typeof PrivateSharingError>[0], string]> =
  {
    'Error.PrivateBuildAlreadyRunning': [
      'PRIVATE_BUILD_ALREADY_RUNNING',
      'A private build is already running for this product.',
    ],
    'Error.InvitationReceiverNotFound': [
      'PRIVATE_RECEIVER_NOT_FOUND',
      'No account exists for this email address.',
    ],
    'Error.InvitationReceiverNotCustomer': [
      'PRIVATE_RECEIVER_NOT_CUSTOMER',
      'This account is not an active customer.',
    ],
    'Error.InvitationSelfNotAllowed': ['PRIVATE_SELF_INVITE', 'You cannot invite yourself.'],
    // Chuỗi lỗi do backend quy định (giữ nguyên).
    'Error.InvitationNoBetaRelease': [
      'PRIVATE_NO_RELEASE',
      'This product has no private release yet.',
    ],
    'Error.InvitationPeriodInvalid': [
      'PRIVATE_PERIOD_INVALID',
      'The invitation period is invalid or already in the past.',
    ],
    'Error.InvitationRateLimitExceeded': [
      'PRIVATE_RATE_LIMITED',
      'Invitation limit reached (20 per hour). Try again later.',
    ],
    'Error.InvitationAlreadyAccepted': [
      'PRIVATE_INVITATION_ALREADY_ACCEPTED',
      'The invitation was already accepted; revoke the entitlement instead.',
    ],
    'Error.InvitationNotFound': ['PRIVATE_INVITATION_NOT_FOUND', 'The invitation was not found.'],
    'Error.PrivateEntitlementNotFound': [
      'PRIVATE_ENTITLEMENT_NOT_FOUND',
      'The private entitlement was not found.',
    ],
    'Error.PrivateEntitlementAlreadyRevoked': [
      'PRIVATE_ENTITLEMENT_ALREADY_REVOKED',
      'The entitlement was already revoked.',
    ],
    'Error.ProductNotFound': ['PRIVATE_PRODUCT_NOT_FOUND', 'The product was not found.'],
    'Error.ProjectNotFound': ['PRIVATE_PROJECT_NOT_FOUND', 'The project was not found.'],
  };

export function toPrivateSharingError(error: unknown): PrivateSharingError {
  if (error instanceof PrivateSharingError) return error;
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    const data = error.response?.data;
    const message = responseMessage(data);
    if (status === 401) {
      return new PrivateSharingError(
        'PRIVATE_SESSION_EXPIRED',
        'The authenticated session is no longer valid.',
        false,
      );
    }
    if (message === 'Error.WorkflowRevisionDraftVersionConflict') {
      return new PrivateSharingError(
        'PRIVATE_DRAFT_VERSION_CONFLICT',
        'The cloud draft changed; sync the project before building.',
        false,
        { currentVersion: responseCurrentVersion(data) },
      );
    }
    const known = KNOWN_ERRORS[message];
    if (known) return new PrivateSharingError(known[0], known[1], status === 429);
    if (status === 403) {
      // 403 trơn = thiếu dòng Permission đã seed; không suy diễn thêm (mục 6).
      return new PrivateSharingError(
        'PRIVATE_FORBIDDEN',
        'Permission denied. Ask the backend team to confirm private sharing permissions are seeded.',
        false,
      );
    }
    if (status === 404) {
      return new PrivateSharingError(
        'PRIVATE_PROJECT_NOT_FOUND',
        'The resource was not found.',
        false,
      );
    }
    if (status === 400 || status === 422) {
      return new PrivateSharingError(
        'PRIVATE_INVALID_INPUT',
        'The private sharing service rejected the request data.',
        false,
      );
    }
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      return new PrivateSharingError('PRIVATE_TIMEOUT', 'The service request timed out.', true);
    }
    if (status !== undefined) {
      return new PrivateSharingError(
        'PRIVATE_SERVER_ERROR',
        'The private sharing service rejected the request.',
        status >= 500 || status === 429,
      );
    }
  }
  return new PrivateSharingError(
    'PRIVATE_NETWORK_UNAVAILABLE',
    'Unable to reach the private sharing service.',
    true,
    undefined,
    { cause: error },
  );
}

async function call<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    throw toPrivateSharingError(error);
  }
}

export function createPrivateSharingApi(): PrivateSharingGateway {
  return {
    startBuild: (accessToken, projectId, body) =>
      call(async () => {
        const response = await request({
          method: 'POST',
          // Đường dẫn do backend quy định (giữ nguyên); phía Studio gọi là "private".
          url: `/api/v1/projects/${seg(projectId)}/beta/build`,
          headers: bearer(accessToken),
          data: body,
        });
        return parse(buildEnvelope, response.data).data;
      }),
    getStatus: (accessToken, projectId) =>
      call(async () => {
        const response = await request({
          method: 'GET',
          url: `/api/v1/projects/${seg(projectId)}/beta`,
          headers: bearer(accessToken),
        });
        return parse(statusEnvelope, response.data).data;
      }),
    listProducts: (accessToken, query) =>
      call(async () => {
        const response = await request({
          method: 'GET',
          url: '/api/v1/products',
          headers: bearer(accessToken),
          params: query,
        });
        const page = parse(productPageEnvelope, response.data).data;
        return {
          items: page.items.map((item) => ({ id: item.id, projectId: item.project.id })),
          totalPages: page.totalPages,
        };
      }),
    createInvitation: (accessToken, productId, body) =>
      call(async () => {
        const response = await request({
          method: 'POST',
          url: `/api/v1/products/${seg(productId)}/invitations`,
          headers: bearer(accessToken),
          data: body,
        });
        return parse(invitationEnvelope, response.data).data;
      }),
    cancelInvitation: (accessToken, invitationId) =>
      call(async () => {
        await request({
          method: 'DELETE',
          url: `/api/v1/invitations/${seg(invitationId)}`,
          headers: bearer(accessToken),
        });
      }),
    listEntitlements: (accessToken, productId, query) =>
      call(async () => {
        const response = await request({
          method: 'GET',
          url: `/api/v1/products/${seg(productId)}/private-entitlements`,
          headers: bearer(accessToken),
          params: query,
        });
        return parse(entitlementPageEnvelope, response.data).data;
      }),
    revokeEntitlement: (accessToken, productId, entitlementId, body) =>
      call(async () => {
        await request({
          method: 'DELETE',
          url: `/api/v1/products/${seg(productId)}/private-entitlements/${seg(entitlementId)}`,
          headers: bearer(accessToken),
          data: body,
        });
      }),
  };
}
