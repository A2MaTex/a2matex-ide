import type { PrivateStatus } from '@domain/private-sharing/private-sharing';

export interface BuildStatusPollerOptions {
  fetchStatus: () => Promise<PrivateStatus>;
  /** Mặc định 4000ms (kế hoạch: 3–5s). */
  intervalMs?: number;
  /** Số lỗi retryable liên tiếp tối đa trước khi dừng. Mặc định 5. */
  maxConsecutiveErrors?: number;
  onError?: (error: unknown, willRetry: boolean) => void;
  onStatus: (status: PrivateStatus) => void;
  /** Mặc định: tiếp tục khi `activeBuild != null`. */
  shouldContinue?: (status: PrivateStatus) => boolean;
}

export interface BuildStatusPoller {
  /** Lấy trạng thái ngay; tiếp tục hỏi lại chỉ khi `activeBuild != null`. */
  start(): void;
  stop(): void;
}

export function createBuildStatusPoller(options: BuildStatusPollerOptions): BuildStatusPoller {
  const intervalMs = options.intervalMs ?? 4000;
  const maxErrors = options.maxConsecutiveErrors ?? 5;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let errors = 0;

  const schedule = (current: number) => {
    timer = setTimeout(() => void tick(current), intervalMs);
  };

  async function tick(current: number) {
    timer = undefined;
    try {
      const status = await options.fetchStatus();
      if (current !== generation) return;
      errors = 0;
      options.onStatus(status);
      // `activeBuild` tắt khi bản phát hành rời BUILDING → dừng, không quay vòng.
      if (options.shouldContinue ? options.shouldContinue(status) : status.activeBuild) {
        schedule(current);
      }
    } catch (error) {
      if (current !== generation) return;
      errors += 1;
      const retryable =
        typeof error === 'object' && error !== null && Reflect.get(error, 'retryable') === true;
      const willRetry = retryable && errors < maxErrors;
      options.onError?.(error, willRetry);
      if (willRetry) schedule(current);
    }
  }

  return {
    start() {
      this.stop();
      errors = 0;
      void tick(generation);
    },
    stop() {
      generation += 1;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
