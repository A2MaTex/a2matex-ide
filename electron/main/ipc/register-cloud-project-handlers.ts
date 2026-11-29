import { ipcMain, type IpcMainInvokeEvent } from 'electron';

import {
  CloudProjectError,
  type CloudProjectErrorCode,
  type ProjectCloudClient,
  type UpdateCloudProjectInput,
} from '@application/project/project-cloud';
import { LocalProjectPersistenceError } from '@application/project/local-project-repository';
import { IPC_CHANNELS } from '@electron/shared/channels';
import type { HostResult } from '@infrastructure/electron/studio-host-api';
import type { WorkflowMergeDecision } from '@domain/project/workflow-merge.types';

function assertTrustedSender(event: IpcMainInvokeEvent) {
  const senderUrl = event.senderFrame?.url ?? event.sender.getURL();
  const developmentUrl = process.env.A2MATEX_DEV_SERVER_URL;
  const trusted =
    senderUrl.startsWith('file:') || (developmentUrl && senderUrl.startsWith(developmentUrl));
  if (!trusted) throw new Error('Untrusted IPC sender');
}

function failure(error: unknown): HostResult<never, CloudProjectErrorCode> {
  const mapped =
    error instanceof CloudProjectError
      ? error
      : error instanceof LocalProjectPersistenceError
        ? new CloudProjectError(
            'CLOUD_LOCAL_STORAGE_ERROR',
            'Cloud data could not be saved locally.',
            error.retryable,
            undefined,
            { cause: error },
          )
        : new CloudProjectError(
            'CLOUD_SERVER_ERROR',
            'The cloud project operation failed.',
            true,
            undefined,
            { cause: error },
          );
  return {
    ok: false,
    error: { code: mapped.code, message: mapped.message, retryable: mapped.retryable },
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

export function registerCloudProjectHandlers(cloud: ProjectCloudClient) {
  handle(IPC_CHANNELS.cloudProjectLoad, () => cloud.load());
  handle(IPC_CHANNELS.cloudProjectOpen, (projectId) =>
    cloud.open(requireString(projectId, 'Project ID')),
  );
  handle(IPC_CHANNELS.cloudProjectRefresh, () => cloud.refresh());
  handle(IPC_CHANNELS.cloudProjectDetail, (projectId) =>
    cloud.getDetail(requireString(projectId, 'Project ID')),
  );
  handle(IPC_CHANNELS.cloudProjectUpdate, (rawInput) => {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Project update is required.', false);
    }
    const projectId = requireString(Reflect.get(rawInput, 'projectId'), 'Project ID');
    const rawLocalId = Reflect.get(rawInput, 'localId');
    const localId = rawLocalId === undefined ? undefined : requireString(rawLocalId, 'Local ID');
    const update = Reflect.get(rawInput, 'update');
    if (!update || typeof update !== 'object' || Array.isArray(update)) {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Project update is required.', false);
    }
    return cloud.update(projectId, update as UpdateCloudProjectInput, localId);
  });
  handle(IPC_CHANNELS.cloudProjectArchive, (projectId) =>
    cloud.archive(requireString(projectId, 'Project ID')),
  );
  handle(IPC_CHANNELS.cloudProjectSync, (localId) => {
    if (typeof localId !== 'string') {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Local project ID is required.', false);
    }
    return cloud.sync(localId);
  });
  handle(IPC_CHANNELS.cloudProjectUpdateFromCloud, (localId) =>
    cloud.updateFromCloud(requireString(localId, 'Local project ID')),
  );
  handle(IPC_CHANNELS.cloudProjectMergeGetActive, (localId) =>
    cloud.getActiveMerge(requireString(localId, 'Local project ID')),
  );
  handle(IPC_CHANNELS.cloudProjectMergeGet, (sessionId) =>
    cloud.getMerge(requireString(sessionId, 'Merge session ID')),
  );
  handle(IPC_CHANNELS.cloudProjectMergeResolve, (rawInput) => {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Merge decision is required.', false);
    }
    return cloud.resolveMerge({
      sessionId: requireString(Reflect.get(rawInput, 'sessionId'), 'Merge session ID'),
      conflictId: requireString(Reflect.get(rawInput, 'conflictId'), 'Conflict ID'),
      decision: parseDecision(Reflect.get(rawInput, 'decision')),
    });
  });
  handle(IPC_CHANNELS.cloudProjectMergeSaveLocal, (sessionId) =>
    cloud.saveMergedLocally(requireString(sessionId, 'Merge session ID')),
  );
  handle(IPC_CHANNELS.cloudProjectMergeSync, (sessionId) =>
    cloud.syncMerged(requireString(sessionId, 'Merge session ID')),
  );
  handle(IPC_CHANNELS.cloudProjectMergeCancel, (sessionId) =>
    cloud.cancelMerge(requireString(sessionId, 'Merge session ID')),
  );
}

function parseDecision(value: unknown): WorkflowMergeDecision | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Merge decision is invalid.', false);
  }
  const resolution = Reflect.get(value, 'resolution');
  const keys = Object.keys(value);
  if ((resolution === 'local' || resolution === 'remote') && keys.length === 1) {
    return { resolution };
  }
  if (resolution === 'custom' && keys.length === 2 && keys.includes('value')) {
    const custom = Reflect.get(value, 'value');
    try {
      if (JSON.stringify(custom) === undefined) throw new Error('not JSON');
      return { resolution, value: JSON.parse(JSON.stringify(custom)) } as WorkflowMergeDecision;
    } catch {
      throw new CloudProjectError(
        'CLOUD_INVALID_INPUT',
        'Custom merge value must be valid JSON.',
        false,
      );
    }
  }
  throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Merge decision is invalid.', false);
}

function requireString(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new CloudProjectError('CLOUD_INVALID_INPUT', `${label} is required.`, false);
  }
  return value;
}
