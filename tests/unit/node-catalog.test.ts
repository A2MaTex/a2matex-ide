import reportFixtureText from '../fixtures/save-report-parity.json?raw';
import type ReportFixture from '../fixtures/save-report-parity.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AuthError,
  AuthSessionService,
  type MainAuthSession,
} from '@application/auth/auth-session';
import {
  NodeCatalogError,
  NodeCatalogService,
  type NodeCatalogCache,
} from '@application/node-catalog/node-catalog';
import { FileNodeCatalogCache } from '@electron/main/adapters/catalog/file-node-catalog-cache';
import { parseNodeCatalogResponse } from '@electron/main/api/node-catalog.api';
import type { NodeCatalogSnapshot } from '@domain/node-catalog/node-catalog';
import fixture from '../fixtures/find-item-workflow.json';

const snapshot: NodeCatalogSnapshot = {
  schemaVersion: 1,
  scope: { server: 'https://catalog.example.test', account: 'alice', runtimeVersion: '0.4.0' },
  catalogHash: 'a'.repeat(64),
  fetchedAt: '2026-12-11T00:00:00Z',
  status: 'fresh',
  nodes: parseNodeCatalogResponse({
    data: { catalogHash: 'a'.repeat(64), nodes: fixture.catalog },
    statusCode: 200,
  }).nodes,
};
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
function setup(cache?: NodeCatalogCache) {
  const auth = {
    getLocalAccount: vi.fn().mockResolvedValue('alice'),
    restore: vi
      .fn()
      .mockResolvedValue({ status: 'authenticated', account: 'alice', persistence: 'secure' }),
    getValidAccessToken: vi.fn().mockResolvedValue('test-token'),
    refreshAccessToken: vi.fn().mockResolvedValue('rotated-token'),
    invalidateSession: vi.fn().mockResolvedValue(undefined),
  };
  const remote = { fetch: vi.fn().mockResolvedValue({ status: 'not-modified' }) };
  const disk = cache ?? {
    read: vi.fn().mockResolvedValue(snapshot),
    write: vi.fn().mockResolvedValue(undefined),
  };
  const service = new NodeCatalogService(
    remote,
    disk,
    auth as unknown as MainAuthSession,
    snapshot.scope.server,
  );
  return { service, auth, remote, cache: disk };
}

describe('cache-first node catalog', () => {
  it('keeps cached report nodes usable when a refreshed mixed catalog is malformed', async () => {
    const fixture: typeof ReportFixture = JSON.parse(reportFixtureText);
    const reportNodes = parseNodeCatalogResponse({
      statusCode: 200,
      data: { catalogHash: 'b'.repeat(64), nodes: [fixture.definition] },
    }).nodes;
    const cached = { ...snapshot, nodes: [...snapshot.nodes, ...reportNodes] };
    const cache = { read: vi.fn().mockResolvedValue(cached), write: vi.fn() };
    const { service, remote } = setup(cache);
    expect((await service.load('0.4.0')).nodes).toEqual(cached.nodes);
    const malformed = structuredClone(fixture.definition);
    malformed.inputSchema.dynamicInputs.reportValue.valueTypeFrom = 'unexpected';
    remote.fetch.mockImplementation(async () =>
      parseNodeCatalogResponse({
        statusCode: 200,
        data: { catalogHash: 'c'.repeat(64), nodes: [malformed] },
      }),
    );
    expect((await service.refresh('0.4.0')).nodes).toEqual(cached.nodes);
    expect(cache.write).not.toHaveBeenCalled();
  });

  it('restores a saved account with the actual auth service while the Backend is offline', async () => {
    const authRemote = {
      login: vi.fn(),
      logout: vi.fn(),
      refresh: vi
        .fn()
        .mockRejectedValue(new AuthError('AUTH_NETWORK_UNAVAILABLE', 'Offline', true)),
    };
    const vault = {
      read: vi.fn().mockResolvedValue({
        scope: { server: snapshot.scope.server, account: 'alice' },
        refreshToken: 'synthetic-refresh-token',
      }),
      replace: vi.fn(),
      clear: vi.fn().mockResolvedValue(undefined),
    };
    const auth = new AuthSessionService(authRemote, vault, snapshot.scope.server);
    const remote = { fetch: vi.fn() };
    const service = new NodeCatalogService(
      remote,
      { read: vi.fn().mockResolvedValue(snapshot), write: vi.fn() },
      auth,
      snapshot.scope.server,
    );
    try {
      expect((await service.load('0.4.0')).status).toBe('cached');
      expect(authRemote.refresh).not.toHaveBeenCalled();
      const other = new NodeCatalogService(
        remote,
        { read: vi.fn().mockResolvedValue(snapshot), write: vi.fn() },
        auth,
        'https://other.example.test',
      );
      await expect(other.load('0.4.0')).rejects.toMatchObject({ code: 'CATALOG_UNAUTHENTICATED' });
      expect((await service.refresh('0.4.0')).status).toBe('cached-offline');
      expect(remote.fetch).not.toHaveBeenCalled();
    } finally {
      await auth.invalidateSession();
    }
  });

  it('loads the saved scope without obtaining a valid access token or contacting the Backend', async () => {
    const { service, auth, remote } = setup();
    auth.getValidAccessToken.mockRejectedValue(
      new AuthError('AUTH_NETWORK_UNAVAILABLE', 'Offline', true),
    );
    expect(await service.load('0.4.0')).toMatchObject({ status: 'cached', nodes: snapshot.nodes });
    expect(auth.getValidAccessToken).not.toHaveBeenCalled();
    expect(remote.fetch).not.toHaveBeenCalled();
    expect(await service.refresh('0.4.0')).toMatchObject({
      status: 'cached-offline',
      nodes: snapshot.nodes,
    });
  });

  it.each([
    ['AUTH_NETWORK_UNAVAILABLE', 'cached-offline'],
    ['AUTH_TIMEOUT', 'cached-offline'],
    ['AUTH_SERVER_ERROR', 'cached-refresh-failed'],
  ] as const)('preserves saved nodes when token refresh fails with %s', async (code, status) => {
    const { service, auth } = setup();
    auth.getValidAccessToken.mockRejectedValue(new AuthError(code, 'Controlled failure', true));
    expect(await service.refresh('0.4.0')).toMatchObject({ status, nodes: snapshot.nodes });
  });

  it('retains cache on transport failure, deduplicates refresh and respects 304', async () => {
    const { service, remote } = setup();
    const values = await Promise.all([service.refresh('0.4.0'), service.refresh('0.4.0')]);
    expect(values.every((value) => value.status === 'fresh')).toBe(true);
    expect(remote.fetch).toHaveBeenCalledTimes(1);
    expect(remote.fetch).toHaveBeenCalledWith(
      expect.objectContaining({ catalogHash: snapshot.catalogHash }),
    );
    remote.fetch.mockRejectedValue(
      new NodeCatalogError('CATALOG_NETWORK_UNAVAILABLE', 'Offline', true),
    );
    expect((await service.refresh('0.4.0')).status).toBe('cached-offline');
  });

  it('does not reuse saved nodes after explicit session expiry or logout', async () => {
    const { service, auth } = setup();
    auth.getValidAccessToken.mockRejectedValue(
      new AuthError('AUTH_SESSION_EXPIRED', 'Sign in again', false),
    );
    await expect(service.refresh('0.4.0')).rejects.toMatchObject({
      code: 'CATALOG_SESSION_EXPIRED',
    });
    auth.getLocalAccount.mockResolvedValue(null);
    await expect(service.load('0.4.0')).rejects.toMatchObject({ code: 'CATALOG_UNAUTHENTICATED' });
  });

  it('keeps disk cache isolated by server, account and Runtime version', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'a2matex-catalog-'));
    directories.push(directory);
    const cache = new FileNodeCatalogCache(directory);
    await cache.write(snapshot);
    const { service, auth, remote } = setup(cache);
    remote.fetch.mockRejectedValue(
      new NodeCatalogError('CATALOG_NETWORK_UNAVAILABLE', 'Offline', true),
    );
    expect((await service.load('0.4.0')).status).toBe('cached');
    await expect(service.load('0.3.0')).rejects.toMatchObject({ code: 'CATALOG_CACHE_MISS' });
    auth.getLocalAccount.mockResolvedValue('bob');
    await expect(service.load('0.4.0')).rejects.toMatchObject({ code: 'CATALOG_CACHE_MISS' });
    const other = new NodeCatalogService(
      remote,
      cache,
      auth as unknown as MainAuthSession,
      'https://other.example.test',
    );
    await expect(other.load('0.4.0')).rejects.toMatchObject({ code: 'CATALOG_CACHE_MISS' });
    expect(await cache.read(snapshot.scope)).toMatchObject({ catalogHash: snapshot.catalogHash });
  });
});
