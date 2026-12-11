import { describe, expect, it, vi } from 'vitest';
import { NodeCatalogError } from '@application/node-catalog/node-catalog';
import { createNodeCatalogStore } from '@presentation/stores/node-catalog-store';
import { parseNodeCatalogResponse } from '@electron/main/api/node-catalog.api';
import type { NodeCatalogSnapshot } from '@domain/node-catalog/node-catalog';
import fixture from '../fixtures/find-item-workflow.json';

const saved: NodeCatalogSnapshot = {
  schemaVersion: 1,
  scope: { server: 'https://catalog.example.test', account: 'alice', runtimeVersion: '0.4.0' },
  catalogHash: 'a'.repeat(64),
  fetchedAt: '2026-12-11T00:00:00Z',
  status: 'cached',
  nodes: parseNodeCatalogResponse({
    data: { catalogHash: 'a'.repeat(64), nodes: fixture.catalog },
    statusCode: 200,
  }).nodes,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('shared catalog state', () => {
  it('keeps saved nodes usable during refresh/failure and publishes a later fresh catalog', async () => {
    const pending = deferred<NodeCatalogSnapshot>();
    const client = {
      load: vi.fn().mockResolvedValue(saved),
      refresh: vi.fn().mockReturnValue(pending.promise),
    };
    const store = createNodeCatalogStore(client, 'alice', '0.4.0');
    await store.getState().load();
    const originalCatalog = store.getState().catalog;
    const first = store.getState().refresh();
    expect(store.getState().refresh()).toBe(first);
    await Promise.resolve();
    expect(store.getState()).toMatchObject({ status: 'ready', refreshing: true });
    expect(store.getState().catalog.length).toBeGreaterThan(0);
    await store.getState().load();
    expect(client.load).toHaveBeenCalledTimes(1);
    pending.resolve({ ...saved, status: 'cached-offline' });
    expect(await first).toBe(false);
    expect(store.getState().catalog).toBe(originalCatalog);
    expect(store.getState()).toMatchObject({
      status: 'ready',
      refreshing: false,
      warning: 'Offline — using saved node catalog.',
    });
    client.refresh.mockResolvedValue({ ...saved, status: 'fresh', catalogHash: 'b'.repeat(64) });
    expect(await store.getState().refresh()).toBe(true);
    expect(store.getState()).toMatchObject({
      snapshot: { catalogHash: 'b'.repeat(64) },
      warning: null,
    });
    client.refresh.mockRejectedValue(
      new NodeCatalogError('CATALOG_NETWORK_UNAVAILABLE', 'Offline', true),
    );
    expect(await store.getState().refresh()).toBe(false);
    expect(store.getState().status).toBe('ready');
  });

  it('does not fetch twice when the first load already downloaded a fresh catalog', async () => {
    const client = {
      load: vi.fn().mockResolvedValue({ ...saved, status: 'fresh' }),
      refresh: vi.fn(),
    };
    const store = createNodeCatalogStore(client, 'alice', '0.4.0');
    expect(await store.getState().refresh()).toBe(true);
    expect(client.load).toHaveBeenCalledTimes(1);
    expect(client.refresh).not.toHaveBeenCalled();
  });

  it('rejects another account/version and clears the palette on session expiry', async () => {
    for (const scope of [
      { ...saved.scope, account: 'bob' },
      { ...saved.scope, runtimeVersion: '0.3.0' },
    ]) {
      const store = createNodeCatalogStore(
        { load: vi.fn().mockResolvedValue({ ...saved, scope }), refresh: vi.fn() },
        'alice',
        '0.4.0',
      );
      expect(await store.getState().load()).toBeNull();
      expect(store.getState()).toMatchObject({ status: 'error', catalog: [], snapshot: null });
    }
    const client = {
      load: vi.fn().mockResolvedValue(saved),
      refresh: vi
        .fn()
        .mockRejectedValue(new NodeCatalogError('CATALOG_SESSION_EXPIRED', 'Sign in', false)),
    };
    const store = createNodeCatalogStore(client, 'alice', '0.4.0');
    await store.getState().load();
    expect(await store.getState().refresh()).toBe(false);
    expect(store.getState()).toMatchObject({ status: 'error', catalog: [], snapshot: null });
  });
});
