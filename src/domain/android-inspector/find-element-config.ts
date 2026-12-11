import { z } from 'zod';
import type { CatalogNodeDefinition } from '@domain/node-catalog/node-catalog';
import type { WorkflowBinding } from '@domain/project/project';
import { isLiteralBinding } from '@domain/workflow/workflow-binding';
import type { JsonValue } from '@shared/types/json-value';
import {
  fieldValueSchema,
  validateObjectValue,
  type ObjectValueSchema,
} from '@domain/schema/object-value-schema';

export const FIND_ELEMENT_TYPE = 'android.find_element';
export const FIND_BINDING_KINDS = [
  'LITERAL',
  'WORKFLOW_INPUT',
  'NODE_OUTPUT',
  'FLOW_VARIABLE',
  'GLOBAL_VARIABLE',
] as const;
export const FIND_INPUT_FIELDS = ['containerResourceId', 'keyword'] as const;
export const FIND_SEARCH_DEFAULTS = {
  direction: 'DOWN',
  maxScrolls: 5,
  searchTimeoutMs: 30_000,
  distancePercent: 100,
  durationMs: 500,
  settleMs: 1000,
} as const;
const safeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const findSearchSchema = z.strictObject({
  direction: z.enum(['DOWN', 'UP', 'LEFT', 'RIGHT']),
  maxScrolls: safeInteger,
  searchTimeoutMs: safeInteger.min(1),
  distancePercent: safeInteger.min(1).max(100),
  durationMs: safeInteger.min(1).max(60_000),
  settleMs: safeInteger,
});
export const findConfigSchema = z.strictObject({
  match: z.enum(['EQ', 'CONTAINS']),
  search: findSearchSchema,
});
export interface FindElementDefinition {
  searchSchema: ObjectValueSchema;
}

/** Recognize the published static inputs; do not interpret the retired query descriptor. */
export function findElementDefinition(
  node: CatalogNodeDefinition,
): FindElementDefinition | undefined {
  if (
    node.type !== FIND_ELEMENT_TYPE ||
    node.runtimeHandler !== FIND_ELEMENT_TYPE ||
    Object.keys(node.inputSchema.properties).length !== FIND_INPUT_FIELDS.length ||
    FIND_INPUT_FIELDS.some(
      (key) =>
        node.inputSchema.properties[key]?.type !== 'string' ||
        node.inputSchema.properties[key]?.minLength !== 1 ||
        !node.inputSchema.required.includes(key),
    ) ||
    FIND_BINDING_KINDS.some((kind) => !node.bindingKinds?.includes(kind)) ||
    !Array.isArray(node.configSchema.properties.match?.enum) ||
    !['EQ', 'CONTAINS'].every((value) =>
      (node.configSchema.properties.match.enum as JsonValue[]).includes(value),
    )
  )
    return undefined;
  const search = node.configSchema.properties.search;
  const properties = search?.properties;
  if (
    search?.type !== 'object' ||
    !properties ||
    Array.isArray(properties) ||
    typeof properties !== 'object'
  )
    return undefined;
  const fields: ObjectValueSchema['properties'] = {};
  for (const key of Object.keys(FIND_SEARCH_DEFAULTS)) {
    const parsed = fieldValueSchema.safeParse(properties[key]);
    if (!parsed.success || parsed.data.type !== (key === 'direction' ? 'string' : 'integer'))
      return undefined;
    fields[key] = parsed.data;
  }
  return {
    searchSchema: {
      type: 'object',
      properties: fields,
      required: Object.keys(FIND_SEARCH_DEFAULTS),
      additionalProperties: false,
    },
  };
}
export function newFindConfig(): Record<string, JsonValue> {
  return { match: 'CONTAINS', search: { ...FIND_SEARCH_DEFAULTS } };
}
/** Only called by an explicit draft action; preserve existing partial values. */
export function initializeFindConfig(
  config: Readonly<Record<string, JsonValue>>,
): Record<string, JsonValue> {
  const initialized = { ...newFindConfig(), ...structuredClone(config) };
  if (config.search && typeof config.search === 'object' && !Array.isArray(config.search))
    initialized.search = { ...FIND_SEARCH_DEFAULTS, ...structuredClone(config.search) };
  return initialized;
}
export interface FindConfigIssue {
  field: string;
  storage: 'config' | 'binding';
  code: 'invalid' | 'unknown';
  message: string;
}
export function validateFindConfiguration(
  config: Readonly<Record<string, JsonValue>>,
  bindings: Readonly<Record<string, WorkflowBinding>>,
  definition?: FindElementDefinition,
): FindConfigIssue[] {
  if (!definition)
    return [
      {
        field: 'match',
        storage: 'config',
        code: 'invalid',
        message:
          'Find Element catalog configuration is unsupported. Refresh the node catalog or update Studio.',
      },
    ];
  const parsed = findConfigSchema.safeParse(config);
  const issues: FindConfigIssue[] = parsed.success
    ? []
    : parsed.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        storage: 'config',
        code: 'invalid',
        message:
          issue.code === 'unrecognized_keys'
            ? `Remove unsupported settings: ${issue.keys.join(', ')}.`
            : issue.path[0] === 'match'
              ? 'Choose Equals or Contains.'
              : 'Enter a valid search setting. Use whole numbers within the displayed range.',
      }));
  if (parsed.success)
    issues.push(
      ...validateObjectValue(definition.searchSchema, parsed.data.search).map((issue) => ({
        ...issue,
        field: `search.${issue.field}`,
        storage: 'config' as const,
        code: 'invalid' as const,
      })),
    );
  for (const key of FIND_INPUT_FIELDS) {
    const binding = bindings[key];
    if (
      isLiteralBinding(binding) &&
      (typeof binding.value !== 'string' ||
        !binding.value.length ||
        /[\uD800-\uDFFF]/u.test(binding.value))
    )
      issues.push({
        field: key,
        storage: 'binding',
        code: 'invalid',
        message: 'Enter nonempty Unicode text. The value is used exactly as entered.',
      });
  }
  return issues;
}
