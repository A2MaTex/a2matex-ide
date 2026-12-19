import { ipcMain, type IpcMainInvokeEvent } from 'electron';

import {
  PrivateSharingError,
  type ListEntitlementsInput,
  type PrivateSharingClient,
  type PrivateSharingErrorCode,
  type RevokeEntitlementInput,
  type SendInvitationInput,
  type StartPrivateBuildInput,
} from '@application/private-sharing/private-sharing';
import { IPC_CHANNELS } from '@electron/shared/channels';
import type { HostResult } from '@infrastructure/electron/studio-host-api';

function assertTrustedSender(event: IpcMainInvokeEvent) {
  const senderUrl = event.senderFrame?.url ?? event.sender.getURL();
  const developmentUrl = process.env.A2MATEX_DEV_SERVER_URL;
  const trusted =
    senderUrl.startsWith('file:') || (developmentUrl && senderUrl.startsWith(developmentUrl));
  if (!trusted) throw new Error('Untrusted IPC sender');
}

function failure(error: unknown): HostResult<never, PrivateSharingErrorCode> {
  const mapped =
    error instanceof PrivateSharingError
      ? error
      : new PrivateSharingError(
          'PRIVATE_SERVER_ERROR',
          'The private sharing operation failed.',
          true,
          undefined,
          { cause: error },
        );
  return {
    ok: false,
    error: {
      code: mapped.code,
      message: mapped.message,
      retryable: mapped.retryable,
      ...(mapped.details ? { details: mapped.details } : {}),
    },
  };
}

function handle(channel: string, operation: (input: unknown) => Promise<unknown>) {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (event, input) => {
    try {
      assertTrustedSender(event);
      return { ok: true, value: await operation(input) };
    } catch (error) {
      return failure(error);
    }
  });
}

/**
 * Đầu vào từ Renderer là `unknown`; `PrivateSharingService` validate chặt (zod `.strict()`)
 * trước khi chạm mạng, nên ở đây chỉ ép kiểu.
 */
export function registerPrivateSharingHandlers(sharing: PrivateSharingClient) {
  handle(IPC_CHANNELS.privateSharingStartBuild, (input) =>
    sharing.startBuild(input as StartPrivateBuildInput),
  );
  handle(IPC_CHANNELS.privateSharingGetStatus, (projectId) =>
    sharing.getPrivateStatus(projectId as string),
  );
  handle(IPC_CHANNELS.privateSharingResolveProduct, (projectId) =>
    sharing.resolveProductId(projectId as string),
  );
  handle(IPC_CHANNELS.privateSharingSendInvitation, (input) =>
    sharing.sendInvitation(input as SendInvitationInput),
  );
  handle(IPC_CHANNELS.privateSharingCancelInvitation, (id) =>
    sharing.cancelInvitation(id as string),
  );
  handle(IPC_CHANNELS.privateSharingListEntitlements, (input) =>
    sharing.listEntitlements(input as ListEntitlementsInput),
  );
  handle(IPC_CHANNELS.privateSharingRevokeEntitlement, (input) =>
    sharing.revokeEntitlement(input as RevokeEntitlementInput),
  );
}
