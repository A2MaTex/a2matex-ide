import { AuthError, type MainAuthSession } from '@application/auth/auth-session';
import { NodeCatalogError, toNodeCatalogError } from '@application/node-catalog/node-catalog.error';
import type {
  NodeCatalogCache,
  NodeCatalogClient,
  NodeCatalogRemoteGateway,
  RemoteCatalogResult,
} from '@application/node-catalog/node-catalog.types';
import {
  nodeCatalogScopeSchema,
  type NodeCatalogScope,
  type NodeCatalogSnapshot,
} from '@domain/node-catalog/node-catalog';

export { NodeCatalogError, toNodeCatalogError } from '@application/node-catalog/node-catalog.error';
export type { NodeCatalogErrorCode } from '@application/node-catalog/node-catalog.error';
export type {
  NodeCatalogCache,
  NodeCatalogClient,
  NodeCatalogRemoteGateway,
  RemoteCatalogResult,
} from '@application/node-catalog/node-catalog.types';

function asCatalogError(error: unknown): NodeCatalogError {
  if (error instanceof AuthError) {
    const code = {
      AUTH_NETWORK_UNAVAILABLE: 'CATALOG_NETWORK_UNAVAILABLE',
      AUTH_TIMEOUT: 'CATALOG_TIMEOUT',
      AUTH_SERVER_ERROR: 'CATALOG_SERVER_ERROR',
      AUTH_SESSION_EXPIRED: 'CATALOG_SESSION_EXPIRED',
    } as const;
    const mapped = code[error.code as keyof typeof code];
    return new NodeCatalogError(
      mapped ?? 'CATALOG_UNAUTHENTICATED',
      mapped ? error.message : 'Sign in before loading the node catalog.',
      error.retryable,
    );
  }
  return toNodeCatalogError(error);
}

function cacheStatus(error: NodeCatalogError): NodeCatalogSnapshot['status'] {
  return error.code === 'CATALOG_NETWORK_UNAVAILABLE' || error.code === 'CATALOG_TIMEOUT'
    ? 'cached-offline'
    : 'cached-refresh-failed';
}

export class NodeCatalogService implements NodeCatalogClient {
  private readonly inFlight = new Map<string, Promise<NodeCatalogSnapshot>>();
  private readonly remote: NodeCatalogRemoteGateway;
  private readonly cache: NodeCatalogCache;
  private readonly auth: MainAuthSession;
  private readonly server: string;
  private readonly now: () => Date;

  constructor(
    remote: NodeCatalogRemoteGateway,
    cache: NodeCatalogCache,
    auth: MainAuthSession,
    server: string,
    now: () => Date = () => new Date(),
  ) {
    this.remote = remote;
    this.cache = cache;
    this.auth = auth;
    this.server = server;
    this.now = now;
  }

  async load(runtimeVersion: string): Promise<NodeCatalogSnapshot> {
    const scope = await this.scopeFor(runtimeVersion);
    const cached = await this.cache.read(scope);
    if (cached) return { ...cached, status: 'cached' };
    return this.sync(scope, null);
  }

  async refresh(runtimeVersion: string): Promise<NodeCatalogSnapshot> {
    return this.sync(await this.scopeFor(runtimeVersion));
  }

  private async scopeFor(runtimeVersion: string): Promise<NodeCatalogScope> {
    const account = await this.auth.getLocalAccount(this.server);
    if (!account) {
      throw new NodeCatalogError(
        'CATALOG_UNAUTHENTICATED',
        'Sign in before loading the node catalog.',
        false,
      );
    }

    const parsedScope = nodeCatalogScopeSchema.safeParse({
      server: this.server,
      account,
      runtimeVersion,
    });
    if (!parsedScope.success) {
      throw new NodeCatalogError('CATALOG_INVALID_INPUT', 'The Runtime version is invalid.', false);
    }

    return parsedScope.data;
  }

  private sync(
    scope: NodeCatalogScope,
    cached?: NodeCatalogSnapshot | null,
  ): Promise<NodeCatalogSnapshot> {
    const key = JSON.stringify(scope);
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const request = this.syncScope(scope, cached).finally(() => {
      if (this.inFlight.get(key) === request) this.inFlight.delete(key);
    });
    this.inFlight.set(key, request);
    return request;
  }

  private async syncScope(
    scope: NodeCatalogScope,
    existingCache?: NodeCatalogSnapshot | null,
  ): Promise<NodeCatalogSnapshot> {
    const cached = existingCache === undefined ? await this.cache.read(scope) : existingCache;

    try {
      const accessToken = await this.auth.getValidAccessToken();
      if (!accessToken) {
        throw new NodeCatalogError(
          'CATALOG_UNAUTHENTICATED',
          'Sign in before loading the node catalog.',
          false,
        );
      }
      let result = await this.fetchWithAuthRetry({
        accessToken,
        runtimeVersion: scope.runtimeVersion,
        ...(cached ? { catalogHash: cached.catalogHash } : {}),
      });

      if (result.status === 'not-modified' && !cached) {
        result = await this.fetchWithAuthRetry({
          accessToken,
          runtimeVersion: scope.runtimeVersion,
        });
      }

      const fetchedAt = this.now().toISOString();
      const snapshot: NodeCatalogSnapshot =
        result.status === 'not-modified'
          ? { ...cached!, fetchedAt, status: 'fresh' }
          : {
              schemaVersion: 1,
              scope,
              catalogHash: result.catalogHash,
              fetchedAt,
              status: 'fresh',
              nodes: result.nodes,
            };

      try {
        await this.cache.write(snapshot);
      } catch {
        throw new NodeCatalogError(
          'CATALOG_CACHE_WRITE_FAILED',
          'The refreshed node catalog could not be cached safely.',
          true,
        );
      }
      return snapshot;
    } catch (error) {
      const mapped = asCatalogError(error);
      if (
        cached &&
        mapped.code !== 'CATALOG_SESSION_EXPIRED' &&
        mapped.code !== 'CATALOG_UNAUTHENTICATED'
      ) {
        return { ...cached, status: cacheStatus(mapped) };
      }
      if (
        !cached &&
        (mapped.code === 'CATALOG_NETWORK_UNAVAILABLE' ||
          mapped.code === 'CATALOG_TIMEOUT' ||
          mapped.code === 'CATALOG_SERVER_ERROR')
      ) {
        throw new NodeCatalogError(
          'CATALOG_CACHE_MISS',
          'No saved node catalog is available. Connect to the backend once to download it.',
          true,
        );
      }
      throw mapped;
    }
  }

  private async fetchWithAuthRetry(input: {
    accessToken: string;
    runtimeVersion: string;
    catalogHash?: string;
  }): Promise<RemoteCatalogResult> {
    try {
      return await this.remote.fetch(input);
    } catch (error) {
      const mapped = asCatalogError(error);
      if (mapped.code !== 'CATALOG_SESSION_EXPIRED') throw mapped;

      let refreshedToken: string | null;
      try {
        refreshedToken = await this.auth.refreshAccessToken();
      } catch (refreshError) {
        if (refreshError instanceof AuthError) throw asCatalogError(refreshError);
        throw new NodeCatalogError(
          'CATALOG_UNAUTHENTICATED',
          'Sign in before loading the node catalog.',
          false,
        );
      }

      if (!refreshedToken) {
        throw new NodeCatalogError(
          'CATALOG_UNAUTHENTICATED',
          'Sign in before loading the node catalog.',
          false,
        );
      }
      try {
        return await this.remote.fetch({ ...input, accessToken: refreshedToken });
      } catch (retryError) {
        const retryMapped = asCatalogError(retryError);
        if (retryMapped.code === 'CATALOG_SESSION_EXPIRED') {
          await this.auth.invalidateSession().catch(() => undefined);
        }
        throw retryMapped;
      }
    }
  }
}
