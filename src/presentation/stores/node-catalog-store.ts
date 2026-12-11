import { createStore } from 'zustand/vanilla';
import {
  NodeCatalogError,
  toNodeCatalogError,
  type NodeCatalogClient,
} from '@application/node-catalog/node-catalog';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import type { NodeCatalogSnapshot } from '@domain/node-catalog/node-catalog';
import type { NodeDefinition } from '@domain/workflow/node-definition';

export interface NodeCatalogStoreState {
  catalog: NodeDefinition[];
  snapshot: NodeCatalogSnapshot | null;
  status: 'loading' | 'ready' | 'error';
  refreshing: boolean;
  error: string | null;
  warning: string | null;
  load(): Promise<NodeCatalogSnapshot | null>;
  refresh(): Promise<boolean>;
}

function cacheMessage(status: NodeCatalogSnapshot['status']) {
  if (status === 'cached') return 'Using saved node catalog.';
  if (status === 'cached-offline') return 'Offline — using saved node catalog.';
  if (status === 'cached-refresh-failed') return 'Catalog refresh failed. Using saved nodes.';
  return null;
}

export function createNodeCatalogStore(
  client: NodeCatalogClient,
  account: string | null,
  runtimeVersion: string,
) {
  let loading: Promise<NodeCatalogSnapshot | null> | null = null;
  let refreshing: Promise<boolean> | null = null;
  return createStore<NodeCatalogStoreState>((set, get) => {
    const apply = (snapshot: NodeCatalogSnapshot) => {
      if (snapshot.scope.account !== account || snapshot.scope.runtimeVersion !== runtimeVersion) {
        throw new NodeCatalogError(
          'CATALOG_INVALID_RESPONSE',
          'The catalog does not match this account and Runtime version.',
          false,
        );
      }
      const current = get();
      const catalog =
        current.snapshot?.catalogHash === snapshot.catalogHash
          ? current.catalog
          : toWorkflowNodeCatalog(snapshot.nodes);
      set({
        snapshot,
        catalog,
        status: 'ready',
        error: null,
        warning: cacheMessage(snapshot.status),
      });
      return snapshot;
    };
    const fail = (reason: unknown) => {
      const error = toNodeCatalogError(reason);
      if (error.code === 'CATALOG_UNAUTHENTICATED' || error.code === 'CATALOG_SESSION_EXPIRED') {
        set({ catalog: [], snapshot: null, status: 'error', error: error.message, warning: null });
      } else if (get().snapshot) {
        set({
          status: 'ready',
          error: null,
          warning: 'Catalog refresh failed. Using saved nodes.',
        });
      } else {
        set({ status: 'error', error: error.message, warning: null });
      }
    };
    return {
      catalog: [],
      snapshot: null,
      status: 'loading',
      refreshing: false,
      error: null,
      warning: null,
      load() {
        if (get().snapshot) return Promise.resolve(get().snapshot);
        if (loading) return loading;
        if (!account) {
          fail(
            new NodeCatalogError(
              'CATALOG_UNAUTHENTICATED',
              'Sign in before loading the node catalog.',
              false,
            ),
          );
          return Promise.resolve(null);
        }
        set({ status: 'loading', error: null });
        loading = client
          .load(runtimeVersion)
          .then(apply)
          .catch((error: unknown) => {
            fail(error);
            return null;
          })
          .finally(() => {
            loading = null;
          });
        return loading;
      },
      refresh() {
        if (refreshing) return refreshing;
        const hadSnapshot = Boolean(get().snapshot);
        set({ refreshing: true });
        refreshing = (async () => {
          const snapshot = await get().load();
          if (!snapshot) return false;
          // An empty disk cache already required one successful network fetch.
          if (!hadSnapshot && snapshot.status === 'fresh') return true;
          const next = await client.refresh(runtimeVersion);
          apply(next);
          return next.status === 'fresh';
        })()
          .catch((error: unknown) => {
            fail(error);
            return false;
          })
          .finally(() => {
            refreshing = null;
            set({ refreshing: false });
          });
        return refreshing;
      },
    };
  });
}
