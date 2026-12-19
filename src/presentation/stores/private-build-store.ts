import { createStore } from 'zustand/vanilla';

import { createBuildStatusPoller } from '@application/private-sharing/build-status-poller';
import {
  PrivateSharingError,
  type PrivateSharingClient,
} from '@application/private-sharing/private-sharing';
import {
  derivePrivateBuildState,
  type PrivateBuildState,
  type PrivateStatus,
} from '@domain/private-sharing/private-sharing';

export interface PrivateStoreError {
  code: PrivateSharingError['code'];
  currentVersion?: number;
  message: string;
}

export interface PrivateBuildStoreState {
  build: PrivateBuildState;
  error: PrivateStoreError | null;
  loading: boolean;
  starting: boolean;
  status: PrivateStatus | null;
  dispose(): void;
  load(projectId: string): Promise<void>;
  start(input: {
    changelog?: string;
    projectId: string;
    sourceDraftVersion: number;
  }): Promise<boolean>;
}

/** Số lần hỏi lại tối đa khi server chưa kịp hiện `activeBuild` sau khi nhận lệnh dựng. */
const SUBMISSION_GRACE_POLLS = 5;

function toStoreError(error: unknown): PrivateStoreError {
  const mapped =
    error instanceof PrivateSharingError
      ? error
      : new PrivateSharingError(
          'PRIVATE_SERVER_ERROR',
          'The private sharing operation failed.',
          true,
        );
  return {
    code: mapped.code,
    message: mapped.message,
    ...(mapped.details?.currentVersion === undefined
      ? {}
      : { currentVersion: mapped.details.currentVersion }),
  };
}

export function createPrivateBuildStore(client: PrivateSharingClient, intervalMs = 4000) {
  let projectKey: string | null = null;
  let pending: { baselineReleaseId: string | null; polls: number; submissionId: string } | null =
    null;

  return createStore<PrivateBuildStoreState>((set, get) => {
    const apply = (status: PrivateStatus) => {
      // Sau khi gửi lệnh dựng, server có thể chưa hiện `activeBuild`: giữ trạng thái "đang dựng"
      // cho tới khi thấy kết quả của chính submission đó (hoặc hết ân hạn).
      let effective = status;
      if (pending && !status.activeBuild) {
        const submission = pending.submissionId;
        const resolved =
          status.lastFailure?.submissionId === submission ||
          status.buildFailure?.submissionId === submission ||
          (status.currentRelease?.releaseId ?? null) !== pending.baselineReleaseId;
        if (resolved || pending.polls >= SUBMISSION_GRACE_POLLS) pending = null;
        else {
          pending.polls += 1;
          effective = {
            ...status,
            activeBuild: {
              submissionId: submission,
              status: 'PENDING_SCAN',
              scanStatus: 'QUEUED',
              createdAt: new Date().toISOString(),
            },
          };
        }
      } else if (status.activeBuild) {
        pending = null;
      }
      set({ status: effective, build: derivePrivateBuildState(effective), error: null });
    };

    const poller = createBuildStatusPoller({
      intervalMs,
      fetchStatus: () => client.getPrivateStatus(projectKey as string),
      onStatus: apply,
      onError: (error, willRetry) => {
        if (!willRetry || get().status === null) set({ error: toStoreError(error) });
      },
      shouldContinue: (status) => Boolean(status.activeBuild) || pending !== null,
    });

    return {
      build: derivePrivateBuildState(null),
      error: null,
      loading: false,
      starting: false,
      status: null,
      dispose() {
        poller.stop();
        pending = null;
        projectKey = null;
      },
      async load(projectId) {
        if (projectKey !== projectId) {
          poller.stop();
          pending = null;
          set({ status: null, build: derivePrivateBuildState(null), error: null });
        }
        projectKey = projectId;
        set({ loading: true });
        try {
          const status = await client.getPrivateStatus(projectId);
          if (projectKey !== projectId) return;
          apply(status);
          if (status.activeBuild) poller.start();
        } catch (error) {
          if (projectKey === projectId) set({ error: toStoreError(error) });
        } finally {
          if (projectKey === projectId) set({ loading: false });
        }
      },
      async start(input) {
        if (get().starting || !get().build.canBuild) return false;
        projectKey = input.projectId;
        set({ starting: true, error: null });
        try {
          const { submissionId } = await client.startBuild(input);
          pending = {
            baselineReleaseId: get().status?.currentRelease?.releaseId ?? null,
            polls: 0,
            submissionId,
          };
          poller.start();
          return true;
        } catch (error) {
          const mapped = toStoreError(error);
          set({ error: mapped });
          // Đã có lượt dựng đang chạy: chuyển sang theo dõi nó thay vì báo lỗi suông.
          if (mapped.code === 'PRIVATE_BUILD_ALREADY_RUNNING') poller.start();
          return false;
        } finally {
          set({ starting: false });
        }
      },
    };
  });
}
