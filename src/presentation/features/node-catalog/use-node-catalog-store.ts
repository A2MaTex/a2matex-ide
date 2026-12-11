import { useContext } from 'react';
import { useStore } from 'zustand';
import { NodeCatalogContext } from './node-catalog-context';
import type { NodeCatalogStoreState } from '@presentation/stores/node-catalog-store';

export function useNodeCatalogStoreApi() {
  const store = useContext(NodeCatalogContext);
  if (!store) throw new Error('NodeCatalogProvider is missing');
  return store;
}

export function useNodeCatalogStore<T>(selector: (state: NodeCatalogStoreState) => T): T {
  return useStore(useNodeCatalogStoreApi(), selector);
}
