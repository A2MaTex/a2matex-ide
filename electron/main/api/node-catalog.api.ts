import axios from 'axios';
import { z } from 'zod';

import {
  NodeCatalogError,
  type NodeCatalogRemoteGateway,
  type RemoteCatalogResult,
} from '@application/node-catalog/node-catalog';
import {
  catalogCapabilitySchema,
  catalogObjectSchema,
  catalogNodeDefinitionSchema,
  catalogTargetingSchema,
  DEFAULT_NODE_CATALOG_RUNTIME_VERSION,
  type CatalogNodeDefinition,
} from '@domain/node-catalog/node-catalog';
import request from '@electron/main/api/request';
import { logMain } from '@electron/main/logger';

const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

const remoteNodeSchema = z
  .object({
    type: z.string(),
    name: z.string(),
    description: z.string(),
    category: z.enum(['FLOW', 'UTILITY', 'ANDROID']),
    runtimeHandler: z.string(),
    minimumRuntimeVersion: z.string(),
    defaultTimeoutMs: z.number(),
    configSchema: catalogObjectSchema,
    inputSchema: catalogObjectSchema,
    outputSchema: catalogObjectSchema,
    outputPorts: z
      .object({
        ports: z.array(z.string().min(1).max(64)).max(100),
        dynamicPorts: z
          .object({ keysFrom: z.string().min(1).max(255) })
          .strict()
          .optional(),
      })
      .strict(),
    editorHints: z
      .object({
        targeting: catalogTargetingSchema.optional(),
        bindingKinds: z
          .array(
            z.enum([
              'LITERAL',
              'WORKFLOW_INPUT',
              'NODE_OUTPUT',
              'FLOW_VARIABLE',
              'GLOBAL_VARIABLE',
            ]),
          )
          .optional(),
      })
      .strict(),
    capabilities: z.array(catalogCapabilitySchema),
  })
  .strict();

const responseSchema = z
  .object({
    data: z
      .object({
        catalogHash: z.string().regex(/^[0-9a-f]{64}$/),
        nodes: z.array(z.unknown()).max(500),
      })
      .strict(),
    statusCode: z.literal(200),
  })
  .strict()
  .transform((response) => response.data);

function normalizeNode(node: z.infer<typeof remoteNodeSchema>): CatalogNodeDefinition {
  return {
    type: node.type,
    displayName: node.name,
    description: node.description,
    category: node.category,
    runtimeHandler: node.runtimeHandler,
    minimumRuntimeVersion: node.minimumRuntimeVersion,
    defaultTimeoutMs: node.defaultTimeoutMs,
    configSchema: node.configSchema,
    inputSchema: node.inputSchema,
    outputSchema: node.outputSchema,
    outputPorts: node.outputPorts,
    ...(node.editorHints.targeting ? { targeting: node.editorHints.targeting } : {}),
    ...(node.editorHints.bindingKinds ? { bindingKinds: node.editorHints.bindingKinds } : {}),
    capabilities: node.capabilities,
  };
}

function describeIssues(error: z.ZodError) {
  return error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.code}`)
    .join('; ');
}

/**
 * Envelope và hash phải đúng; từng node thì được kiểm riêng. Node mà Studio chưa hiểu (server
 * mới hơn Studio) bị bỏ qua và ghi log thay vì làm hỏng cả catalog — Studio vốn không thể
 * hiển thị hay cấu hình node đó.
 */
export function parseNodeCatalogResponse(input: unknown): {
  catalogHash: string;
  nodes: CatalogNodeDefinition[];
  skipped: { index: number; issues: string; type: string }[];
} {
  const response = responseSchema.parse(input);
  const nodes: CatalogNodeDefinition[] = [];
  const skipped: { index: number; issues: string; type: string }[] = [];

  response.nodes.forEach((raw, index) => {
    const type =
      typeof raw === 'object' &&
      raw !== null &&
      typeof (raw as { type?: unknown }).type === 'string'
        ? (raw as { type: string }).type.slice(0, 100)
        : 'unknown';
    const remote = remoteNodeSchema.safeParse(raw);
    if (!remote.success) {
      skipped.push({ index, type, issues: describeIssues(remote.error) });
      return;
    }
    const definition = catalogNodeDefinitionSchema.safeParse(normalizeNode(remote.data));
    if (!definition.success) {
      skipped.push({ index, type, issues: describeIssues(definition.error) });
      return;
    }
    nodes.push(definition.data);
  });

  return { catalogHash: response.catalogHash, nodes, skipped };
}

export interface GetNodeCatalogInput {
  accessToken: string;
  runtimeVersion: string;
  catalogHash?: string;
}

export async function getNodeCatalog(input: GetNodeCatalogInput): Promise<RemoteCatalogResult> {
  try {
    const response = await request({
      url: '/api/v1/node-catalog',
      method: 'GET',
      params: { runtimeVersion: input.runtimeVersion || DEFAULT_NODE_CATALOG_RUNTIME_VERSION },
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        ...(input.catalogHash ? { 'If-None-Match': `"${input.catalogHash}"` } : {}),
      },
      validateStatus: (status) => status === 200 || status === 304,
      maxContentLength: MAX_CATALOG_BYTES,
    });

    if (response.status === 304) return { status: 'not-modified' };
    if (JSON.stringify(response.data).length > MAX_CATALOG_BYTES) {
      throw new NodeCatalogError(
        'CATALOG_INVALID_RESPONSE',
        'The node catalog response exceeds the supported size.',
        true,
      );
    }

    let parsed: ReturnType<typeof parseNodeCatalogResponse> | null = null;
    try {
      parsed = parseNodeCatalogResponse(response.data);
    } catch (parseError) {
      // Only paths and codes are logged, never payload values.
      logMain('error', 'node_catalog_invalid_response', {
        issues:
          parseError instanceof z.ZodError
            ? describeIssues(parseError)
            : 'unexpected parser failure',
      });
    }
    if (!parsed) {
      throw new NodeCatalogError(
        'CATALOG_INVALID_RESPONSE',
        'The node catalog response is invalid.',
        true,
      );
    }
    for (const node of parsed.skipped) {
      logMain('error', 'node_catalog_node_skipped', {
        index: node.index,
        issues: node.issues,
        type: node.type,
      });
    }

    return { status: 'modified', catalogHash: parsed.catalogHash, nodes: parsed.nodes };
  } catch (error) {
    if (error instanceof NodeCatalogError) throw error;

    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      logMain('error', 'node_catalog_request_failed', {
        code: error.code ?? 'none',
        status: status ?? 0,
      });
      if (status === 401 || status === 403) {
        throw new NodeCatalogError(
          'CATALOG_SESSION_EXPIRED',
          'The authenticated session is no longer valid.',
          false,
        );
      }
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        throw new NodeCatalogError('CATALOG_TIMEOUT', 'The node catalog request timed out.', true);
      }
      if (status !== undefined) {
        throw new NodeCatalogError(
          'CATALOG_SERVER_ERROR',
          'The node catalog service rejected the request.',
          status >= 500 || status === 429,
        );
      }
    }

    throw new NodeCatalogError(
      'CATALOG_NETWORK_UNAVAILABLE',
      'Unable to reach the node catalog service.',
      true,
    );
  }
}

export function createNodeCatalogApi(): NodeCatalogRemoteGateway {
  return { fetch: (input) => getNodeCatalog(input) };
}
