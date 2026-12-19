import { validateSetVariableConfiguration } from './set-variable';
import { validateSaveReportConfiguration } from './save-report';
import { CALL_API_TYPE } from './call-api.constants';
import { validateCallApiConfiguration } from './call-api';
import {
  MAX_NODE_POST_DELAY_MS,
  type WorkflowBinding,
  type WorkflowNode,
} from '@domain/project/project';
import {
  emptyObjectValueSchema,
  validateObjectValue,
  type ObjectValueIssue,
  type ObjectValueSchema,
} from '@domain/schema/object-value-schema';
import {
  bindingInputsFor,
  inputSchemaFor,
  switchRules,
  type BindingInputDefinition,
  type NodeDefinition,
} from '@domain/workflow/node-definition';
import {
  defaultBindingFor,
  isLiteralBinding,
  literalBinding,
  preferredBindingKind,
  validateWorkflowBinding,
} from '@domain/workflow/workflow-binding';
import type { JsonValue } from '@shared/types/json-value';
import { canonicalNodeMessages, nodeMessagesSchema } from '@domain/workflow/node-messages';
import {
  FIND_ITEM_TYPE,
  validateFindConfiguration,
} from '@domain/android-inspector/find-item-config';

export interface NodeConfigurationDraft {
  nodeId: string;
  baseRevision: number;
  config: Record<string, JsonValue>;
  inputSchema: ObjectValueSchema;
  bindingInputs: Record<string, BindingInputDefinition>;
  bindings: Record<string, WorkflowBinding>;
  errorPolicy: WorkflowNode['errorPolicy'];
  timeoutMs?: number;
  postDelayMs?: number;
  messages?: WorkflowNode['messages'];
  retryPolicy?: WorkflowNode['retryPolicy'];
}

export interface NodeConfigurationIssue extends ObjectValueIssue {
  storage: 'binding' | 'config' | 'execution';
}

function withDefaults(
  schema: ObjectValueSchema,
  values: Readonly<Record<string, JsonValue>>,
): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = structuredClone(values);
  for (const [field, property] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(result, field) && property.default !== undefined) {
      result[field] = structuredClone(property.default);
    }
  }
  return result;
}

function withBindingDefaults(
  inputs: Readonly<Record<string, BindingInputDefinition>>,
  bindings: Readonly<Record<string, WorkflowBinding>>,
  preserveReferences = false,
) {
  const result: Record<string, WorkflowBinding> = structuredClone(bindings);
  for (const [field, input] of Object.entries(inputs)) {
    const existing = result[field];
    const preferred = input.required ? preferredBindingKind(input) : undefined;
    const unresolvedReference =
      (existing?.kind === 'WORKFLOW_INPUT' && existing.inputName === '') ||
      (existing?.kind === 'NODE_OUTPUT' && existing.nodeId === '' && existing.field === '') ||
      ((existing?.kind === 'FLOW_VARIABLE' || existing?.kind === 'GLOBAL_VARIABLE') &&
        existing.name === '');
    if (existing && (preserveReferences || !(preferred === 'LITERAL' && unresolvedReference)))
      continue;
    if (input.required && input.valueSchema?.default !== undefined && input.bindingKinds.LITERAL) {
      result[field] = literalBinding(input.valueSchema.default);
      continue;
    }
    if (preferred) result[field] = defaultBindingFor(input, preferred);
  }
  return result;
}

export function createNodeConfigurationDraft(
  node: WorkflowNode,
  baseRevision: number,
  definition?: NodeDefinition,
): NodeConfigurationDraft {
  const config = structuredClone(node.config);
  const inputSchema = definition
    ? (inputSchemaFor(definition, config) ?? emptyObjectValueSchema())
    : emptyObjectValueSchema();
  const bindings = Object.fromEntries(
    Object.entries(node.bindings).map(([field, binding]) => [
      field,
      binding.kind === 'constant' && isLiteralBinding(binding)
        ? literalBinding(binding.value)
        : structuredClone(binding),
    ]),
  );
  const bindingInputs = definition ? bindingInputsFor(definition, config) : {};
  return {
    nodeId: node.id,
    baseRevision,
    config,
    inputSchema: structuredClone(inputSchema),
    bindingInputs,
    bindings:
      definition?.type === FIND_ITEM_TYPE ||
      definition?.type === CALL_API_TYPE ||
      definition?.setVariable ||
      definition?.saveReport
        ? bindings
        : withBindingDefaults(bindingInputs, bindings, Boolean(definition?.targeting)),
    errorPolicy: node.errorPolicy,
    ...(node.timeoutMs === undefined ? {} : { timeoutMs: node.timeoutMs }),
    ...(node.postDelayMs === undefined ? {} : { postDelayMs: node.postDelayMs }),
    ...(node.messages === undefined ? {} : { messages: structuredClone(node.messages) }),
    ...(node.retryPolicy ? { retryPolicy: structuredClone(node.retryPolicy) } : {}),
  };
}

export function setDraftConfigValue(
  draft: NodeConfigurationDraft,
  field: string,
  value: JsonValue | undefined,
): NodeConfigurationDraft {
  if (value === undefined) {
    const config = { ...draft.config };
    delete config[field];
    return { ...draft, config };
  }
  return { ...draft, config: { ...draft.config, [field]: structuredClone(value) } };
}

export function setDraftBindingValue(
  draft: NodeConfigurationDraft,
  field: string,
  value: JsonValue | undefined,
): NodeConfigurationDraft {
  return setDraftBinding(draft, field, value === undefined ? undefined : literalBinding(value));
}

export function setDraftBinding(
  draft: NodeConfigurationDraft,
  field: string,
  binding: WorkflowBinding | undefined,
): NodeConfigurationDraft {
  if (binding === undefined) {
    const bindings = { ...draft.bindings };
    delete bindings[field];
    return { ...draft, bindings };
  }
  return {
    ...draft,
    bindings: { ...draft.bindings, [field]: structuredClone(binding) },
  };
}

export function selectDraftTargetMode(
  draft: NodeConfigurationDraft,
  definition: NodeDefinition,
  mode: string,
): NodeConfigurationDraft {
  if (mode === draft.config.targetMode) return draft;
  const targetMode = definition.configSchema?.properties.targetMode;
  const allowed = targetMode?.type === 'string' ? targetMode.enum : undefined;
  const selected = definition.targeting?.modes.find((entry) => entry.mode === mode);
  if (!allowed?.includes(mode) || !selected) return draft;

  const ownedFields = new Set(
    definition.targeting?.modes.flatMap((entry) => Object.keys(entry.bindingSchema.properties)),
  );
  const bindings = Object.fromEntries(
    Object.entries(draft.bindings).filter(([field]) => !ownedFields.has(field)),
  );
  const config = { ...draft.config, targetMode: mode };
  const inputSchema = structuredClone(selected.bindingSchema);
  const bindingInputs = bindingInputsFor(definition, config);

  return {
    ...draft,
    config,
    inputSchema,
    bindingInputs,
    bindings: withBindingDefaults(bindingInputs, bindings),
  };
}

export function validateNodeConfigurationDraft(
  draft: NodeConfigurationDraft,
  definition: NodeDefinition,
): NodeConfigurationIssue[] {
  const issues: NodeConfigurationIssue[] = [];
  const messages = nodeMessagesSchema.optional().safeParse(draft.messages);
  if (!messages.success) {
    issues.push(
      ...messages.error.issues.map((entry) => ({
        field: ['messages', ...entry.path].join('.'),
        storage: 'execution' as const,
        code: 'invalid' as const,
        message: entry.message,
      })),
    );
  }
  if (definition.setVariable) {
    issues.push(
      ...validateSetVariableConfiguration(
        draft.config,
        draft.bindings,
        definition.setVariable.bindingKinds,
      ),
    );
  } else if (definition.saveReport) {
    issues.push(
      ...validateSaveReportConfiguration(
        draft.config,
        draft.bindings,
        definition.saveReport.bindingKinds,
      ),
    );
  } else if (definition.callApi) {
    issues.push(...validateCallApiConfiguration(draft.config, draft.bindings));
    if (
      draft.retryPolicy &&
      ((draft.retryPolicy.maxAttempts ?? 1) !== 1 || (draft.retryPolicy.delayMs ?? 0) !== 0)
    )
      issues.push({
        field: 'retryPolicy',
        storage: 'execution',
        code: 'invalid',
        message: 'Call API permits one attempt with no retry delay. Reset this policy.',
      });
  } else if (definition.type === FIND_ITEM_TYPE) {
    issues.push(...validateFindConfiguration(draft.config, draft.bindings, definition.findItem));
  } else if (definition.configSchema) {
    const supported = new Set(Object.keys(definition.configSchema.properties));
    const config = Object.fromEntries(
      Object.entries(draft.config).filter(([field]) => supported.has(field)),
    );
    issues.push(
      ...validateObjectValue(
        definition.configSchema,
        withDefaults(definition.configSchema, config),
      ).map((entry) => ({ ...entry, storage: 'config' as const })),
    );
    for (const field of Object.keys(draft.config)) {
      if (!supported.has(field) && !(definition.switch && field === 'rules')) {
        issues.push({
          field,
          storage: 'config',
          code: 'unknown',
          message: 'Remove this unsupported setting.',
        });
      }
    }
  }

  const inputs: Record<string, BindingInputDefinition> =
    definition.type === FIND_ITEM_TYPE ||
    definition.callApi ||
    definition.saveReport ||
    definition.setVariable
      ? bindingInputsFor(definition, draft.config)
      : { ...draft.bindingInputs };
  if (definition.switch) {
    const leftValue = draft.bindings.value?.value;
    const leftType =
      typeof leftValue === 'string'
        ? 'string'
        : typeof leftValue === 'number'
          ? 'number'
          : typeof leftValue === 'boolean'
            ? 'boolean'
            : undefined;
    const rules = switchRules(draft.config);
    const rawRules = draft.config.rules;
    if (
      !Array.isArray(rawRules) ||
      rules.length !== rawRules.length ||
      rules.length < definition.switch.minimumRules ||
      rules.length > definition.switch.maximumRules ||
      new Set(rules.map(({ id }) => id)).size !== rules.length
    ) {
      issues.push({
        field: 'rules',
        storage: 'config',
        code: 'invalid',
        message: 'Configure valid Switch branches with supported conditions.',
      });
    }
    for (const [index, rule] of rules.entries()) {
      const operator = definition.switch.operators.find(({ value }) => value === rule.operator);
      if (!operator) {
        issues.push({
          field: 'rules',
          storage: 'config',
          code: 'invalid',
          message: `Branch ${index + 1}: choose a supported condition.`,
        });
      } else if (operator.operandCount === 1) {
        inputs[rule.id] = { ...definition.switch.operand, name: rule.id };
      } else if (draft.bindings[rule.id]) {
        issues.push({
          field: rule.id,
          storage: 'binding',
          code: 'invalid',
          message: `Branch ${index + 1}: this condition does not use a comparison value. Remove its saved value.`,
        });
      }
      if (operator && leftType && !operator.supportedTypes.includes(leftType)) {
        issues.push({
          field: 'rules',
          storage: 'config',
          code: 'invalid',
          message: `Branch ${index + 1}: choose a condition that supports ${leftType} values.`,
        });
      }
      const operandValue = draft.bindings[rule.id]?.value;
      if (
        operator?.operandCount === 1 &&
        leftType &&
        operandValue !== undefined &&
        typeof operandValue !== leftType
      ) {
        issues.push({
          field: rule.id,
          storage: 'binding',
          code: 'invalid',
          message: `Branch ${index + 1}: Compare with must have the same value type as Value to compare.`,
        });
      }
    }
  }

  for (const [field, input] of Object.entries(
    definition.saveReport || definition.setVariable ? {} : inputs,
  )) {
    for (const message of validateWorkflowBinding(draft.bindings[field], input)) {
      issues.push({
        field,
        storage: 'binding',
        code: 'invalid',
        message,
      });
    }
  }
  for (const field of Object.keys(
    definition.saveReport || definition.setVariable ? {} : draft.bindings,
  )) {
    if (!Object.hasOwn(inputs, field)) {
      issues.push({
        field,
        storage: 'binding',
        code: 'unknown',
        message: 'Remove this unsupported setting.',
      });
    }
  }

  if (
    draft.postDelayMs !== undefined &&
    (!Number.isInteger(draft.postDelayMs) ||
      draft.postDelayMs < 0 ||
      draft.postDelayMs > MAX_NODE_POST_DELAY_MS)
  ) {
    issues.push({
      field: 'postDelayMs',
      storage: 'execution',
      code: 'invalid',
      message: `Enter a whole number from 0 to ${MAX_NODE_POST_DELAY_MS} ms.`,
    });
  }
  if (
    draft.timeoutMs !== undefined &&
    (!Number.isInteger(draft.timeoutMs) || draft.timeoutMs < 1 || draft.timeoutMs > 600_000)
  ) {
    issues.push({
      field: 'timeoutMs',
      storage: 'execution',
      code: 'invalid',
      message: 'Enter a whole-number timeout from 1 to 600000 ms.',
    });
  }
  if (
    draft.retryPolicy?.maxAttempts !== undefined &&
    (!Number.isInteger(draft.retryPolicy.maxAttempts) ||
      draft.retryPolicy.maxAttempts < 1 ||
      draft.retryPolicy.maxAttempts > 3)
  ) {
    issues.push({
      field: 'maxAttempts',
      storage: 'execution',
      code: 'invalid',
      message: 'Enter a whole number of total attempts from 1 to 3.',
    });
  }
  if (
    draft.retryPolicy?.delayMs !== undefined &&
    (!Number.isInteger(draft.retryPolicy.delayMs) ||
      draft.retryPolicy.delayMs < 0 ||
      draft.retryPolicy.delayMs > 60_000)
  ) {
    issues.push({
      field: 'delayMs',
      storage: 'execution',
      code: 'invalid',
      message: 'Enter a whole-number retry delay from 0 to 60000 ms.',
    });
  }
  return issues;
}

export function configurationCommitPayload(
  draft: NodeConfigurationDraft,
  definition: NodeDefinition,
) {
  const messages = canonicalNodeMessages(draft.messages);
  const retryPolicy = draft.retryPolicy
    ? Object.fromEntries(
        Object.entries(draft.retryPolicy).filter(([, value]) => value !== undefined),
      )
    : undefined;
  return {
    nodeId: draft.nodeId,
    baseRevision: draft.baseRevision,
    config:
      definition.type === FIND_ITEM_TYPE ||
      definition.callApi ||
      definition.saveReport ||
      definition.setVariable
        ? structuredClone(draft.config)
        : definition.configSchema
          ? {
              ...withDefaults(definition.configSchema, draft.config),
              ...(definition.switch ? { rules: structuredClone(draft.config.rules ?? []) } : {}),
            }
          : structuredClone(draft.config),
    bindings:
      definition.type === FIND_ITEM_TYPE ||
      definition.callApi ||
      definition.saveReport ||
      definition.setVariable
        ? structuredClone(draft.bindings)
        : withBindingDefaults(draft.bindingInputs, draft.bindings, Boolean(definition.targeting)),
    errorPolicy: draft.errorPolicy,
    ...(draft.timeoutMs === undefined ? {} : { timeoutMs: draft.timeoutMs }),
    ...(draft.postDelayMs ? { postDelayMs: draft.postDelayMs } : {}),
    ...(messages ? { messages } : {}),
    ...(retryPolicy && Object.keys(retryPolicy).length > 0
      ? { retryPolicy: structuredClone(retryPolicy) }
      : {}),
  };
}
