import type { MainAuthSession } from '@application/auth/auth.types';
import {
  PrivateSharingError,
  type PrivateSharingErrorDetails,
} from '@application/private-sharing/private-sharing.error';
import {
  assertInvitationPeriod,
  idSchema,
  listEntitlementsSchema,
  parseInput,
  revokeEntitlementSchema,
  sendInvitationSchema,
  startBuildSchema,
} from '@application/private-sharing/private-sharing-input';
import type {
  ListEntitlementsInput,
  PrivateSharingClient,
  PrivateSharingGateway,
  RevokeEntitlementInput,
  SendInvitationInput,
  StartPrivateBuildInput,
} from '@application/private-sharing/private-sharing.types';
import type {
  PrivateStatus,
  Invitation,
  Paged,
  PrivateEntitlement,
} from '@domain/private-sharing/private-sharing';

export { PrivateSharingError } from '@application/private-sharing/private-sharing.error';
export type {
  PrivateSharingErrorCode,
  PrivateSharingErrorDetails,
} from '@application/private-sharing/private-sharing.error';
export type * from '@application/private-sharing/private-sharing.types';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const PRODUCT_PAGE_SIZE = 100;
const MAX_PRODUCT_PAGES = 20;

type PrivateSharingAuth = Pick<
  MainAuthSession,
  'getValidAccessToken' | 'invalidateSession' | 'refreshAccessToken'
>;

export class PrivateSharingService implements PrivateSharingClient {
  private readonly gateway: PrivateSharingGateway;
  private readonly auth: PrivateSharingAuth;
  private readonly now: () => number;

  constructor(gateway: PrivateSharingGateway, auth: PrivateSharingAuth, now?: () => number) {
    this.gateway = gateway;
    this.auth = auth;
    this.now = now ?? (() => Date.now());
  }

  async startBuild(input: StartPrivateBuildInput) {
    const { projectId, ...body } = parseInput(startBuildSchema, input, 'Private build request');
    // projectId đi ở đường dẫn; thân chỉ gồm các khoá còn lại (server .strict()).
    const result = await this.withToken((token) => this.gateway.startBuild(token, projectId, body));
    return { submissionId: result.id };
  }

  async getPrivateStatus(projectId: string): Promise<PrivateStatus> {
    const id = parseInput(idSchema, projectId, 'Project ID');
    try {
      return await this.withToken((token) => this.gateway.getStatus(token, id));
    } catch (error) {
      // Backend trả 404 ProjectNotFound cho cả "chưa từng dựng" lẫn "không phải của bạn".
      // Với project chưa dựng lần nào đây là trạng thái trống bình thường; nếu thật sự không
      // thuộc publisher thì lệnh dựng sẽ báo 404 ở bước sau.
      if (error instanceof PrivateSharingError && error.code === 'PRIVATE_PROJECT_NOT_FOUND') {
        return { activeBuild: null, buildFailure: null, currentRelease: null, lastFailure: null };
      }
      throw error;
    }
  }

  async sendInvitation(input: SendInvitationInput): Promise<Invitation> {
    const { productId, ...body } = parseInput(sendInvitationSchema, input, 'Invitation');
    assertInvitationPeriod(body.startsAt, body.expiresAt, this.now());
    return this.withToken((token) => this.gateway.createInvitation(token, productId, body));
  }

  async resolveProductId(projectId: string): Promise<string | null> {
    const id = parseInput(idSchema, projectId, 'Project ID');
    return this.withToken(async (token) => {
      for (let page = 1; page <= MAX_PRODUCT_PAGES; page += 1) {
        const result = await this.gateway.listProducts(token, { page, limit: PRODUCT_PAGE_SIZE });
        const match = result.items.find((product) => product.projectId === id);
        if (match) return match.id;
        if (page >= result.totalPages) return null;
      }
      return null;
    });
  }

  async cancelInvitation(invitationId: string) {
    const id = parseInput(idSchema, invitationId, 'Invitation ID');
    await this.withToken((token) => this.gateway.cancelInvitation(token, id));
  }

  async listEntitlements(input: ListEntitlementsInput): Promise<Paged<PrivateEntitlement>> {
    const parsed = parseInput(listEntitlementsSchema, input, 'Entitlement query');
    return this.withToken((token) =>
      this.gateway.listEntitlements(token, parsed.productId, {
        page: parsed.page ?? DEFAULT_PAGE,
        limit: parsed.limit ?? DEFAULT_LIMIT,
      }),
    );
  }

  async revokeEntitlement(input: RevokeEntitlementInput) {
    const parsed = parseInput(revokeEntitlementSchema, input, 'Revocation');
    await this.withToken((token) =>
      this.gateway.revokeEntitlement(token, parsed.productId, parsed.entitlementId, {
        reason: parsed.reason,
      }),
    );
  }

  private async withToken<T>(operation: (accessToken: string) => Promise<T>): Promise<T> {
    const accessToken = await this.auth.getValidAccessToken();
    if (!accessToken) throw sessionExpired();
    try {
      return await operation(accessToken);
    } catch (error) {
      if (!isSessionExpired(error)) throw error;
      const refreshed = await this.auth.refreshAccessToken();
      if (!refreshed) throw error;
      try {
        return await operation(refreshed);
      } catch (retryError) {
        if (isSessionExpired(retryError)) {
          await this.auth.invalidateSession().catch(() => undefined);
        }
        throw retryError;
      }
    }
  }
}

function sessionExpired(details?: PrivateSharingErrorDetails) {
  return new PrivateSharingError(
    'PRIVATE_SESSION_EXPIRED',
    'Sign in before using private sharing features.',
    false,
    details,
  );
}

function isSessionExpired(error: unknown) {
  return error instanceof PrivateSharingError && error.code === 'PRIVATE_SESSION_EXPIRED';
}
