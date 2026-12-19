import { createStore } from 'zustand/vanilla';

import {
  PrivateSharingError,
  type PrivateSharingClient,
} from '@application/private-sharing/private-sharing';
import type {
  Invitation,
  Paged,
  PrivateEntitlement,
} from '@domain/private-sharing/private-sharing';
import type { PrivateStoreError } from '@presentation/stores/private-build-store';

export interface PrivateSharingState {
  /** Lời mời gửi trong phiên này (API không có route liệt kê lời mời đang chờ của publisher). */
  invitations: Invitation[];
  entitlements: Paged<PrivateEntitlement> | null;
  error: PrivateStoreError | null;
  loadingEntitlements: boolean;
  /** Mã lời mời / quyền đang xử lý, để vô hiệu đúng hàng. */
  busyId: string | null;
  productId: string | null;
  /** `true` khi đã tra xong nhưng project chưa có product. */
  noProduct: boolean;
  resolving: boolean;
  submitting: boolean;
  cancelInvitation(invitationId: string): Promise<boolean>;
  dispose(): void;
  init(projectId: string): Promise<void>;
  loadEntitlements(page?: number): Promise<void>;
  revoke(input: { entitlementId: string; reason: string }): Promise<boolean>;
  /** Trả `'created' | 'existing'` khi thành công (200 trả lại lời mời đang treo nếu mời trùng). */
  invite(input: {
    email: string;
    expiresAt: string;
    startsAt: string;
  }): Promise<'created' | 'existing' | null>;
}

const PAGE_SIZE = 10;

function toStoreError(error: unknown): PrivateStoreError {
  const mapped =
    error instanceof PrivateSharingError
      ? error
      : new PrivateSharingError(
          'PRIVATE_SERVER_ERROR',
          'The private sharing operation failed.',
          true,
        );
  return { code: mapped.code, message: mapped.message };
}

export function createPrivateSharingStore(client: PrivateSharingClient) {
  let projectKey: string | null = null;

  return createStore<PrivateSharingState>((set, get) => ({
    invitations: [],
    entitlements: null,
    error: null,
    loadingEntitlements: false,
    busyId: null,
    productId: null,
    noProduct: false,
    resolving: false,
    submitting: false,
    dispose() {
      projectKey = null;
    },
    async init(projectId) {
      if (projectKey === projectId && get().productId) {
        await get().loadEntitlements(get().entitlements?.page ?? 1);
        return;
      }
      projectKey = projectId;
      set({
        invitations: [],
        entitlements: null,
        error: null,
        productId: null,
        noProduct: false,
        resolving: true,
      });
      try {
        const productId = await client.resolveProductId(projectId);
        if (projectKey !== projectId) return;
        if (!productId) {
          set({ noProduct: true });
          return;
        }
        set({ productId });
      } catch (error) {
        if (projectKey === projectId) set({ error: toStoreError(error) });
        return;
      } finally {
        if (projectKey === projectId) set({ resolving: false });
      }
      await get().loadEntitlements(1);
    },
    async loadEntitlements(page = 1) {
      const productId = get().productId;
      if (!productId) return;
      set({ loadingEntitlements: true });
      try {
        const result = await client.listEntitlements({ productId, page, limit: PAGE_SIZE });
        if (get().productId === productId) set({ entitlements: result });
      } catch (error) {
        set({ error: toStoreError(error) });
      } finally {
        set({ loadingEntitlements: false });
      }
    },
    async invite(input) {
      const productId = get().productId;
      if (!productId || get().submitting) return null;
      set({ submitting: true, error: null });
      try {
        const invitation = await client.sendInvitation({ productId, ...input });
        const existing = get().invitations.some((item) => item.id === invitation.id);
        set({
          invitations: existing ? get().invitations : [invitation, ...get().invitations],
        });
        return existing ? 'existing' : 'created';
      } catch (error) {
        set({ error: toStoreError(error) });
        return null;
      } finally {
        set({ submitting: false });
      }
    },
    async cancelInvitation(invitationId) {
      set({ busyId: invitationId, error: null });
      try {
        await client.cancelInvitation(invitationId);
        set({ invitations: get().invitations.filter((item) => item.id !== invitationId) });
        return true;
      } catch (error) {
        const mapped = toStoreError(error);
        // Đã được chấp nhận: lời mời không còn "đang chờ", quyền nằm ở danh sách quyền.
        if (mapped.code === 'PRIVATE_INVITATION_ALREADY_ACCEPTED') {
          set({ invitations: get().invitations.filter((item) => item.id !== invitationId) });
          void get().loadEntitlements(1);
        }
        set({ error: mapped });
        return false;
      } finally {
        set({ busyId: null });
      }
    },
    async revoke({ entitlementId, reason }) {
      const productId = get().productId;
      if (!productId) return false;
      set({ busyId: entitlementId, error: null });
      try {
        await client.revokeEntitlement({ productId, entitlementId, reason });
        await get().loadEntitlements(get().entitlements?.page ?? 1);
        return true;
      } catch (error) {
        const mapped = toStoreError(error);
        if (mapped.code === 'PRIVATE_ENTITLEMENT_ALREADY_REVOKED') {
          void get().loadEntitlements(get().entitlements?.page ?? 1);
        }
        set({ error: mapped });
        return false;
      } finally {
        set({ busyId: null });
      }
    },
  }));
}
