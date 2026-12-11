import { createContext } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { NodeCatalogStoreState } from '@presentation/stores/node-catalog-store';

export const NodeCatalogContext = createContext<StoreApi<NodeCatalogStoreState> | null>(null);
