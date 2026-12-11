import { useState, type ReactNode } from 'react';
import type { NodeCatalogClient } from '@application/node-catalog/node-catalog';
import { DEFAULT_NODE_CATALOG_RUNTIME_VERSION } from '@domain/node-catalog/node-catalog';
import { useAuth } from '@presentation/features/auth/use-auth';
import { createNodeCatalogStore } from '@presentation/stores/node-catalog-store';
import { NodeCatalogContext } from './node-catalog-context';

interface Props {
  client: NodeCatalogClient;
  children: ReactNode;
}

export function NodeCatalogProvider({ client, children }: Props) {
  const { session } = useAuth();
  const account = session.status === 'authenticated' ? session.account : null;
  return (
    <ScopedCatalogProvider
      key={JSON.stringify([account, DEFAULT_NODE_CATALOG_RUNTIME_VERSION])}
      account={account}
      client={client}
    >
      {children}
    </ScopedCatalogProvider>
  );
}

function ScopedCatalogProvider({ account, client, children }: Props & { account: string | null }) {
  const [store] = useState(() =>
    createNodeCatalogStore(client, account, DEFAULT_NODE_CATALOG_RUNTIME_VERSION),
  );
  return <NodeCatalogContext.Provider value={store}>{children}</NodeCatalogContext.Provider>;
}
