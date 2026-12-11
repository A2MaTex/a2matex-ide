import { NodeCatalogError, type NodeCatalogClient } from '@application/node-catalog/node-catalog';
import type { NodeCatalogSnapshot } from '@domain/node-catalog/node-catalog';

export class HostNodeCatalogClient implements NodeCatalogClient {
  load(runtimeVersion: string) {
    return this.request('load', runtimeVersion);
  }

  refresh(runtimeVersion: string) {
    return this.request('refresh', runtimeVersion);
  }

  private async request(
    action: 'load' | 'refresh',
    runtimeVersion: string,
  ): Promise<NodeCatalogSnapshot> {
    if (!window.studioHost) {
      throw new NodeCatalogError(
        'CATALOG_CONFIGURATION_ERROR',
        'Node catalog is only available in the desktop app.',
        false,
      );
    }
    try {
      const result = await window.studioHost.catalog[action](runtimeVersion);
      if (result.ok) return result.value;
      throw new NodeCatalogError(result.error.code, result.error.message, result.error.retryable);
    } catch (error) {
      if (error instanceof Error && error.message.includes('No handler registered')) {
        throw new NodeCatalogError(
          'CATALOG_CONFIGURATION_ERROR',
          'The desktop process is out of date. Restart the desktop app, then retry.',
          false,
        );
      }
      throw error;
    }
  }
}

export const hostNodeCatalogClient = new HostNodeCatalogClient();
