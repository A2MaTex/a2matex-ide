// @vitest-environment node
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeHttpClient } from '@electron/main/runtime/http/runtime-http-client';
import { registerRuntimeHandlers } from '@electron/main/ipc/register-runtime-handlers';
import {
  runtimeReportInputSchema,
  runtimeReportPageSchema,
} from '@application/runtime/runtime.schema';
import type { RuntimeOperations, RuntimeReportPage } from '@application/runtime/runtime.types';
import type { RuntimeRunController } from '@electron/main/runtime/run/runtime-run-coordinator';
import { IPC_CHANNELS } from '@electron/shared/channels';

const handlers = vi.hoisted(
  () => new Map<string, (event: unknown, input: unknown) => Promise<unknown>>(),
);
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    removeHandler: (key: string) => handlers.delete(key),
    handle: (key: string, handler: never) => handlers.set(key, handler),
  },
}));
const group = '51d4baf2-2b86-49a2-9367-3c67541e7338';
const device = 'c020ba64-9ea2-448d-9aa4-30f29d8b4236';
function page(): RuntimeReportPage {
  return {
    runGroupId: group,
    status: 'FAILED',
    columns: [
      { name: '__proto__', type: 'string' },
      { name: 'Passed', type: 'boolean' },
    ],
    devices: [
      {
        deviceExecutionId: device,
        adbSerial: 'emulator-5554',
        status: 'FAILED',
        report: {
          values: JSON.parse('{"__proto__":"Tiếng Việt 📚","Passed":false}'),
          updatedAt: '2026-12-18T03:30:00.000Z',
        },
      },
    ],
    nextAfterOrdinal: null,
  };
}
let respond: (req: IncomingMessage, res: ServerResponse) => void;
let client: RuntimeHttpClient;
const server = createServer((req, res) => respond(req, res));
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test listener');
  client = new RuntimeHttpClient({
    apiBaseUrl: `http://127.0.0.1:${address.port}/api/v1`,
    sessionToken: 'local-test-token',
  });
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  respond = (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(page()));
  };
});

describe('Report wire contract through the real native HTTP adapter', () => {
  it('preserves own keys/Unicode/scalars and rejects missing, mistyped, extra or duplicate fields', () => {
    const valid = runtimeReportPageSchema.parse(page());
    expect(Object.hasOwn(valid.devices[0].report!.values, '__proto__')).toBe(true);
    expect(valid.devices[0].report!.values.__proto__).toBe('Tiếng Việt 📚');
    for (const values of [
      {},
      { __proto__: 'missing own field', Passed: false },
      { Passed: 'false' },
      { Passed: false, extra: 0 },
    ]) {
      const bad = page();
      bad.devices[0].report!.values = values as never;
      expect(runtimeReportPageSchema.safeParse(bad).success).toBe(false);
    }
    const duplicate = page();
    duplicate.columns.push(duplicate.columns[0]);
    expect(runtimeReportPageSchema.safeParse(duplicate).success).toBe(false);
    expect(
      runtimeReportInputSchema.safeParse({ requestId: randomUUID(), runGroupId: group, limit: 0 })
        .success,
    ).toBe(false);
    expect(
      runtimeReportInputSchema.safeParse({
        requestId: randomUUID(),
        runGroupId: group,
        packagePath: 'no',
      }).success,
    ).toBe(false);
  });
  it('sends only the local Bearer, no GET body, and preserves omitted versus zero cursors', async () => {
    const urls: string[] = [];
    respond = (req, res) => {
      urls.push(req.url!);
      expect(req.headers.authorization).toBe('Bearer local-test-token');
      expect(req.headers['content-type']).toBeUndefined();
      expect(req.headers['content-length']).toBeUndefined();
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(page()));
    };
    const signal = new AbortController().signal;
    expect((await client.reports({ runGroupId: group }, signal)).status).toBe('FAILED');
    await client.reports({ runGroupId: group, afterOrdinal: 0, limit: 1 }, signal);
    expect(urls).toEqual([
      `/api/v1/runs/${group}/reports?limit=20`,
      `/api/v1/runs/${group}/reports?limit=1&afterOrdinal=0`,
    ]);
  });
  it('accepts valid pages above the ordinary 2 MiB limit, without accepting another run', async () => {
    const large = page();
    large.columns = [{ name: 'Text', type: 'string' }];
    large.devices = Array.from({ length: 40 }, () => ({
      deviceExecutionId: randomUUID(),
      adbSerial: randomUUID(),
      status: 'SUCCEEDED',
      report: { values: { Text: 'x'.repeat(60_000) }, updatedAt: '2026-12-18T03:30:00.000Z' },
    }));
    respond = (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(large));
    };
    expect(
      (await client.reports({ runGroupId: group, limit: 100 }, new AbortController().signal))
        .devices,
    ).toHaveLength(40);
    large.runGroupId = randomUUID();
    await expect(
      client.reports({ runGroupId: group, limit: 100 }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'RUNTIME_INVALID_RESPONSE' });
  });
  it('maps read errors and cancellation without disguising them as successful empty reports', async () => {
    for (const [status, code] of [
      [401, 'UNAUTHORIZED'],
      [404, 'RESOURCE_NOT_FOUND'],
      [500, 'PERSISTENCE_FAILED'],
    ] as const) {
      respond = (_req, res) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ error: { code, message: 'Safe read failure', retryable: false } }),
        );
      };
      await expect(
        client.reports({ runGroupId: group }, new AbortController().signal),
      ).rejects.toMatchObject({ httpStatus: status, runtimeCode: code });
    }
    const controller = new AbortController();
    controller.abort();
    await expect(client.reports({ runGroupId: group }, controller.signal)).rejects.toMatchObject({
      code: 'RUNTIME_REQUEST_CANCELLED',
    });
  });
});

it('scopes IPC cancellation to the sender, rejects late results and permits historical reads without live ownership', async () => {
  let finish!: (value: RuntimeReportPage) => void;
  let signal!: AbortSignal;
  const reports = vi.fn((_query, value) => {
    signal = value;
    return new Promise<RuntimeReportPage>((resolve) => {
      finish = resolve;
    });
  });
  const runs = {
    onPreparationChanged: () => () => {},
    ownsRunGroup: vi.fn(() => false),
    runById: vi.fn(),
  };
  const dispose = registerRuntimeHandlers(
    { reports, onStatusChanged: () => () => {} } as unknown as RuntimeOperations,
    { runs: runs as unknown as RuntimeRunController },
  );
  const sender = Object.assign(new EventEmitter(), { id: 1, getURL: () => 'file:///studio.html' });
  const other = Object.assign(new EventEmitter(), { id: 2, getURL: () => 'file:///studio.html' });
  const requestId = randomUUID();
  const read = handlers.get(IPC_CHANNELS.runtimeGetRunReports)!;
  const cancel = handlers.get(IPC_CHANNELS.runtimeCancelRunReports)!;
  const reply = read({ sender }, { requestId, runGroupId: group });
  await cancel({ sender: other }, { requestId });
  expect(signal.aborted).toBe(false);
  await cancel({ sender }, { requestId });
  expect(signal.aborted).toBe(true);
  finish(page());
  expect(await reply).toMatchObject({ ok: false, error: { code: 'RUNTIME_REQUEST_CANCELLED' } });
  expect(await read({ sender }, { requestId, runGroupId: 'bad' })).toMatchObject({ ok: false });
  const historical = read({ sender }, { requestId: randomUUID(), runGroupId: group });
  finish(page());
  expect(await historical).toMatchObject({ ok: true, value: { runGroupId: group } });
  expect(runs.ownsRunGroup).not.toHaveBeenCalled();
  expect(runs.runById).not.toHaveBeenCalled();
  const destroyed = read({ sender }, { requestId: randomUUID(), runGroupId: group });
  sender.emit('destroyed');
  expect(signal.aborted).toBe(true);
  finish(page());
  expect(await destroyed).toMatchObject({
    ok: false,
    error: { code: 'RUNTIME_REQUEST_CANCELLED' },
  });
  expect(
    await read(
      { sender: { getURL: () => 'https://untrusted.test' } },
      { requestId, runGroupId: group },
    ),
  ).toMatchObject({ ok: false });
  dispose();
});
