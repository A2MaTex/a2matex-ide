import { useEffect, useRef, useState } from 'react';

import type { RuntimeReportPage, RuntimeRunGroupStatus } from '@application/runtime/runtime.types';
import {
  RUNTIME_REPORT_PAGE_SIZE,
  RUNTIME_REPORT_REFRESH_MS,
} from '@application/runtime/runtime-report.constants';

const active = (status: RuntimeRunGroupStatus | null) =>
  status === 'RUNNING' || status === 'PAUSED';

export function useRunReports(
  runGroupId: string | null,
  afterOrdinal: number | undefined,
  status: RuntimeRunGroupStatus | null,
  visible: boolean,
) {
  const [state, setState] = useState<{
    runGroupId: string | null;
    afterOrdinal?: number;
    page: RuntimeReportPage | null;
    loading: boolean;
    error: string | null;
  }>({ runGroupId: null, page: null, loading: false, error: null });
  const [documentVisible, setDocumentVisible] = useState(document.visibilityState !== 'hidden');
  const control = useRef<{ refresh(): void } | null>(null);
  const latestStatus = useRef({ runGroupId, status });

  useEffect(() => {
    const changed = () => setDocumentVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);

  useEffect(() => {
    if (!visible || !documentVisible || !runGroupId) return;
    const runtime = window.studioHost?.runtime;
    if (!runtime?.getRunReports) return;
    let disposed = false;
    let requestId: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastStarted = -Infinity;
    let pending = false;
    let blocked = false;
    let savedStatus: RuntimeRunGroupStatus | null = null;
    const clearTimer = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const cancel = () => {
      const id = requestId;
      requestId = null;
      if (id) void runtime.cancelRunReports({ requestId: id }).catch(() => {});
    };
    const update = (values: Partial<typeof state>) =>
      setState((old) => ({
        ...(old.runGroupId === runGroupId && old.afterOrdinal === afterOrdinal
          ? old
          : { runGroupId, afterOrdinal, page: null, loading: false, error: null }),
        ...values,
      }));
    const schedule = () => {
      clearTimer();
      timer = setTimeout(
        () => void load(),
        Math.max(0, lastStarted + RUNTIME_REPORT_REFRESH_MS - Date.now()),
      );
    };
    const load = async () => {
      if (disposed || blocked) return;
      if (requestId) {
        pending = true;
        return;
      }
      clearTimer();
      const id = crypto.randomUUID();
      requestId = id;
      lastStarted = Date.now();
      update({ loading: true });
      try {
        const result = await runtime.getRunReports({
          requestId: id,
          runGroupId,
          afterOrdinal,
          limit: RUNTIME_REPORT_PAGE_SIZE,
        });
        if (disposed || requestId !== id) return;
        if (!result.ok)
          throw new Error(
            result.error.httpStatus === 404 ? 'Saved run not found.' : result.error.message,
          );
        savedStatus = result.value.status;
        update({ page: result.value, error: null });
      } catch (reason) {
        if (disposed || requestId !== id) return;
        blocked = true;
        update({ error: reason instanceof Error ? reason.message : 'Could not refresh results.' });
      } finally {
        if (!disposed && requestId === id) {
          requestId = null;
          update({ loading: false });
          if (!blocked && (pending || active(latestStatus.current.status ?? savedStatus)))
            schedule();
          pending = false;
        }
      }
    };
    const refresh = () => {
      blocked = false;
      if (requestId) pending = true;
      else schedule();
    };
    control.current = { refresh };
    const unsubscribe = runtime.onStatusChanged((next) => {
      if (!['STOPPING', 'STOPPED', 'FAILED'].includes(next.state)) return;
      blocked = true;
      clearTimer();
      cancel();
      update({
        loading: false,
        error: 'Runtime connection changed. Refresh results to reconnect.',
      });
    });
    void load();
    return () => {
      disposed = true;
      control.current = null;
      clearTimer();
      cancel();
      unsubscribe();
    };
  }, [runGroupId, afterOrdinal, visible, documentVisible]);

  useEffect(() => {
    const previous = latestStatus.current;
    latestStatus.current = { runGroupId, status };
    if (previous.runGroupId === runGroupId && status !== null && previous.status !== status) {
      control.current?.refresh(); // A terminal transition queues a final read behind any current read.
    }
  }, [runGroupId, status]);

  const matching = state.runGroupId === runGroupId && state.afterOrdinal === afterOrdinal;
  return {
    page: matching ? state.page : null,
    error: !window.studioHost?.runtime.getRunReports
      ? 'Restart Studio to load the execution results bridge.'
      : matching
        ? state.error
        : null,
    loading: matching && state.loading,
    refresh: () => control.current?.refresh(),
  };
}
