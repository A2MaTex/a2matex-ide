import type {
  PrivateStatus,
  Invitation,
  Paged,
  PrivateEntitlement,
} from '@domain/private-sharing/private-sharing';

export interface StartPrivateBuildInput {
  /** Mặc định phía server: "Private build". Tối đa 2000 ký tự. */
  changelog?: string;
  projectId: string;
  sourceDraftVersion: number;
}

export interface SendInvitationInput {
  email: string;
  /** ISO 8601 CÓ offset. */
  expiresAt: string;
  productId: string;
  startsAt: string;
}

export interface ListEntitlementsInput {
  limit?: number;
  page?: number;
  productId: string;
}

export interface RevokeEntitlementInput {
  entitlementId: string;
  productId: string;
  reason: string;
}

/** Cổng HTTP (Electron Main). Mỗi hàm nhận token đã hợp lệ. */
export interface PrivateSharingGateway {
  cancelInvitation(accessToken: string, invitationId: string): Promise<void>;
  createInvitation(
    accessToken: string,
    productId: string,
    body: { email: string; expiresAt: string; startsAt: string },
  ): Promise<Invitation>;
  getStatus(accessToken: string, projectId: string): Promise<PrivateStatus>;
  /** `GET /products` của publisher: chỉ cần `id` và `project.id` để tra productId. */
  listProducts(
    accessToken: string,
    query: { limit: number; page: number },
  ): Promise<{
    items: { id: string; projectId: string }[];
    totalPages: number;
  }>;
  listEntitlements(
    accessToken: string,
    productId: string,
    query: { limit: number; page: number },
  ): Promise<Paged<PrivateEntitlement>>;
  revokeEntitlement(
    accessToken: string,
    productId: string,
    entitlementId: string,
    body: { reason: string },
  ): Promise<void>;
  startBuild(
    accessToken: string,
    projectId: string,
    body: { changelog?: string; sourceDraftVersion: number },
  ): Promise<{ id: string }>;
}

/** Giao diện use case mà Renderer dùng (qua IPC) và Main hiện thực. */
export interface PrivateSharingClient {
  cancelInvitation(invitationId: string): Promise<void>;
  getPrivateStatus(projectId: string): Promise<PrivateStatus>;
  /** productId của project (quan hệ 1–1); null nếu project chưa có product. */
  resolveProductId(projectId: string): Promise<string | null>;
  listEntitlements(input: ListEntitlementsInput): Promise<Paged<PrivateEntitlement>>;
  revokeEntitlement(input: RevokeEntitlementInput): Promise<void>;
  sendInvitation(input: SendInvitationInput): Promise<Invitation>;
  startBuild(input: StartPrivateBuildInput): Promise<{ submissionId: string }>;
}
