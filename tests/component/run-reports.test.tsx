import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudioHostApi } from '@infrastructure/electron/studio-host-api';
import type {
  RuntimeReportPage,
  RuntimeRunSnapshot,
  RuntimeStatus,
} from '@application/runtime/runtime.types';
import { RunReports } from '@presentation/features/test-run/RunReports';

const group = '51d4baf2-2b86-49a2-9367-3c67541e7338';
const otherGroup = 'c020ba64-9ea2-448d-9aa4-30f29d8b4236';
const originalHost = window.studioHost;
const listeners = new Set<(value: RuntimeStatus) => void>();
const read = vi.fn();
const cancel = vi.fn(async () => ({ ok: true, value: undefined }));
const host = {
  runtime: {
    getRunReports: read,
    cancelRunReports: cancel,
    onStatusChanged: (callback: (value: RuntimeStatus) => void) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
  },
  system: { writeClipboardText: vi.fn(async () => true) },
} as unknown as StudioHostApi;
function page(runGroupId = group): RuntimeReportPage {
  return {
    runGroupId,
    status: 'RUNNING',
    columns: [
      { name: 'Product', type: 'string' },
      { name: 'Passed', type: 'boolean' },
      { name: 'Count', type: 'number' },
      { name: '__proto__', type: 'string' },
    ],
    devices: [
      {
        deviceExecutionId: otherGroup,
        adbSerial: 'emulator-5554',
        status: 'FAILED',
        report: {
          values: JSON.parse(
            '{"Product":"Sách tiếng Việt 📚","Passed":false,"Count":0,"__proto__":""}',
          ),
          updatedAt: '2026-12-18T03:30:00.000Z',
        },
      },
    ],
    nextAfterOrdinal: null,
  };
}
function snapshot(
  status: RuntimeRunSnapshot['runGroup']['status'] = 'RUNNING',
): RuntimeRunSnapshot {
  return {
    cursor: '1',
    runGroup: {
      id: group,
      requestId: group,
      status,
      createdAt: '2026-12-18T03:30:00.000Z',
      finishedAt: null,
      summary: {
        total: 2,
        queued: 0,
        running: 1,
        paused: 0,
        succeeded: 0,
        failed: 1,
        cancelled: 0,
        interrupted: 0,
      },
    },
    deviceExecutions: [],
  };
}
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
const ok = (value = page()) => ({ ok: true, value });
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  listeners.clear();
  Object.defineProperty(window, 'studioHost', { configurable: true, value: host });
  read.mockResolvedValue(ok());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(window, 'studioHost', { configurable: true, value: originalHost });
});

describe('Device results display and navigation', () => {
  it('shows ordered scalar values, a failed device with its retained report, and the whole-group summary', async () => {
    render(<RunReports snapshot={snapshot()} visible />);
    await flush();
    const table = screen.getByRole('table', { name: 'Device execution results' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Device', 'Status', 'Last saved', 'Product', 'Passed', 'Count', '__proto__']);
    for (const text of ['Sách tiếng Việt 📚', 'false', '0', 'Empty text', 'FAILED'])
      expect(within(table).getByText(text)).toBeTruthy();
    expect(screen.getByLabelText('Run summary').textContent).toContain('total: 2');
    fireEvent.click(screen.getByRole('button', { name: 'Copy run ID' }));
    await flush();
    expect(host.system.writeClipboardText).toHaveBeenCalledWith(group);
  });
  it('distinguishes no report schema from no device save and paginates with a zero cursor', async () => {
    const first = page();
    first.devices[0].report = null;
    first.nextAfterOrdinal = 0;
    const second = page();
    second.devices[0].adbSerial = 'emulator-5556';
    read.mockResolvedValueOnce(ok(first)).mockResolvedValueOnce(ok(second));
    render(<RunReports snapshot={snapshot('SUCCEEDED')} visible />);
    await flush();
    expect(screen.getByText('No report saved')).toBeTruthy();
    expect(read.mock.calls[0][0].afterOrdinal).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await flush();
    expect(read.mock.calls[1][0].afterOrdinal).toBe(0);
    expect(screen.getByText('emulator-5556')).toBeTruthy();
    const empty = page();
    empty.columns = [];
    empty.devices[0].report = null;
    read.mockResolvedValueOnce(ok(empty));
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await flush();
    expect(read.mock.calls[2][0].afterOrdinal).toBeUndefined();
    expect(screen.getByText('This workflow does not define a report.')).toBeTruthy();
  });
  it('opens historical results without changing active-run state or requiring a live owner', async () => {
    const historical = page(otherGroup);
    historical.status = 'INTERRUPTED';
    read.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok(historical));
    render(<RunReports snapshot={snapshot()} visible />);
    await flush();
    fireEvent.change(screen.getByLabelText('Saved run ID'), { target: { value: otherGroup } });
    fireEvent.click(screen.getByRole('button', { name: 'Open saved run' }));
    await flush();
    expect(read.mock.calls[1][0].runGroupId).toBe(otherGroup);
    expect(screen.getByText('INTERRUPTED')).toBeTruthy();
    expect(
      screen.getByText('Historical report. Group summary is unavailable in this view.'),
    ).toBeTruthy();
    await tick(10_000);
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Current run' }));
    await flush();
    expect(read.mock.lastCall![0].runGroupId).toBe(group);
    expect(screen.getByLabelText('Run summary')).toBeTruthy();
  });
});

describe('Bounded report reads and stale completions', () => {
  it('refreshes at two seconds, replaces a loop result, and retains it with a stale warning after failure', async () => {
    const updated = page();
    updated.devices[0].report!.values.Product = 'Latest result';
    read
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(ok(updated))
      .mockResolvedValueOnce({ ok: false, error: { message: 'Read failed', httpStatus: 500 } });
    render(<RunReports snapshot={snapshot()} visible />);
    await flush();
    await tick(1999);
    expect(read).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Latest result')).toBeTruthy();
    expect(screen.queryByText('Sách tiếng Việt 📚')).toBeNull();
    await tick(2000);
    expect(screen.getByRole('alert').textContent).toContain('stale');
    expect(screen.getByText('Latest result')).toBeTruthy();
    await tick(10_000);
    expect(read).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await flush();
    await tick(0);
    expect(read).toHaveBeenCalledTimes(4);
  });
  it('queues a final terminal read behind an in-flight request and stops polling afterward', async () => {
    let finish!: (value: unknown) => void;
    read
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(ok());
    const ui = render(<RunReports snapshot={snapshot()} visible />);
    await flush();
    ui.rerender(<RunReports snapshot={snapshot('SUCCEEDED')} visible />);
    await flush();
    await tick(6000);
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish(ok());
    });
    await tick(0);
    expect(read).toHaveBeenCalledTimes(2);
    await tick(10_000);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('cancels hidden/obsolete reads, discards late replies and stops on Runtime loss', async () => {
    let finish!: (value: unknown) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const ui = render(<RunReports snapshot={snapshot()} visible />);
    await flush();
    const requestId = read.mock.calls[0][0].requestId;
    ui.rerender(<RunReports snapshot={snapshot()} visible={false} />);
    await flush();
    expect(cancel).toHaveBeenCalledWith({ requestId });
    await tick(10_000);
    expect(read).toHaveBeenCalledTimes(1);
    const fresh = page();
    fresh.devices[0].report!.values.Product = 'Fresh session';
    read.mockResolvedValue(ok(fresh));
    ui.rerender(<RunReports snapshot={snapshot()} visible />);
    await flush();
    await act(async () => {
      finish(ok());
    });
    expect(screen.getByText('Fresh session')).toBeTruthy();
    expect(screen.queryByText('Sách tiếng Việt 📚')).toBeNull();
    act(() => listeners.forEach((notify) => notify({ state: 'STOPPED' })));
    await tick(10_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toContain('Runtime connection changed');
  });
});
