import { z } from 'zod';
import type { WorkflowBinding } from '@domain/project/project';
import type { JsonValue } from '@shared/types/json-value';
import type { BindingInputDefinition } from './node-definition';
import type { NodeConfigurationIssue } from './node-configuration-draft';
import { validateWorkflowBinding } from './workflow-binding';
import { goJsonBytes } from '@domain/schema/json-bytes';
import { emptyObjectValueSchema, type ObjectValueSchema } from '@domain/schema/object-value-schema';
import {
  NODE_FIELD_NAME_MAX_LENGTH,
  NODE_FIELD_NAME_PATTERN,
  WORKFLOW_INPUT_MAX_FIELDS,
} from './call-api.constants';
import {
  SET_VARIABLE_NAME_PATTERN,
  SET_VARIABLE_OPERATORS,
  SET_VARIABLE_SCALAR_TYPES,
  SET_VARIABLE_MAX_VALUE_BYTES,
} from './set-variable.constants';

const destination = { name: z.string(), scope: z.enum(['FLOW', 'RUN_GROUP']) };
const inputKey = z.string().max(NODE_FIELD_NAME_MAX_LENGTH).regex(NODE_FIELD_NAME_PATTERN);
// Incomplete names stay editable; semantic validation happens before committing.
export const variableConfigShape = z
  .discriminatedUnion('operation', [
    z.strictObject({ ...destination, operation: z.literal('ASSIGN').optional() }),
    z.strictObject({
      ...destination,
      operation: z.literal('CONVERT'),
      targetType: z.enum(SET_VARIABLE_SCALAR_TYPES),
    }),
    z.strictObject({
      ...destination,
      operation: z.literal('CALCULATE'),
      initialInputKey: inputKey,
      steps: z
        .array(z.strictObject({ operator: z.enum(SET_VARIABLE_OPERATORS), inputKey }))
        .min(1)
        .max(WORKFLOW_INPUT_MAX_FIELDS - 1),
    }),
    z.strictObject({
      ...destination,
      operation: z.literal('BUILD_TEXT'),
      parts: z.array(z.strictObject({ inputKey })).min(1).max(WORKFLOW_INPUT_MAX_FIELDS),
    }),
  ])
  .superRefine((config, ctx) => {
    const keys =
      config.operation === 'CALCULATE'
        ? [config.initialInputKey, ...config.steps.map((row) => row.inputKey)]
        : config.operation === 'BUILD_TEXT'
          ? config.parts.map((row) => row.inputKey)
          : ['value'];
    if (new Set(keys).size !== keys.length)
      ctx.addIssue({
        code: 'custom',
        path: [config.operation === 'CALCULATE' ? 'steps' : 'parts'],
        message: 'Configure these values again to repair duplicate references.',
      });
  });
export type VariableConfig = z.infer<typeof variableConfigShape>;
export type VariableOperation = 'ASSIGN' | 'CONVERT' | 'CALCULATE' | 'BUILD_TEXT';
export interface VariableValues {
  config: Record<string, JsonValue>;
  bindings: Record<string, WorkflowBinding>;
}

export function variableInputKeys(config: VariableConfig): string[] {
  return config.operation === 'CALCULATE'
    ? [config.initialInputKey, ...config.steps.map((row) => row.inputKey)]
    : config.operation === 'BUILD_TEXT'
      ? config.parts.map((row) => row.inputKey)
      : ['value'];
}
export function variableInputSchema(
  config: Readonly<Record<string, JsonValue>>,
): ObjectValueSchema {
  const parsed = variableConfigShape.safeParse(config);
  if (!parsed.success || parsed.data.operation !== 'CALCULATE') return emptyObjectValueSchema();
  const keys = variableInputKeys(parsed.data);
  return {
    type: 'object',
    properties: Object.fromEntries(keys.map((key) => [key, { type: 'number' as const }])),
    required: keys,
    additionalProperties: false,
  };
}
export function variableBindingInputs(
  config: Readonly<Record<string, JsonValue>>,
  kinds: BindingInputDefinition['bindingKinds'],
): Record<string, BindingInputDefinition> {
  const parsed = variableConfigShape.safeParse(config);
  if (!parsed.success) return {};
  const numeric = parsed.data.operation === 'CALCULATE';
  return Object.fromEntries(
    variableInputKeys(parsed.data).map((name) => {
      const bindingKinds = structuredClone(kinds);
      if (numeric && bindingKinds.LITERAL) bindingKinds.LITERAL.literalTypes = ['number'];
      return [
        name,
        {
          name,
          required: true,
          bindingKinds,
          ...(numeric ? { valueSchema: { type: 'number' as const }, acceptInteger: true } : {}),
        },
      ];
    }),
  );
}
export function validateSetVariableConfiguration(
  config: Readonly<Record<string, JsonValue>>,
  bindings: Readonly<Record<string, WorkflowBinding>>,
  kinds: BindingInputDefinition['bindingKinds'],
): NodeConfigurationIssue[] {
  const parsed = variableConfigShape.safeParse(config);
  if (!parsed.success)
    return parsed.error.issues.map((entry) => ({
      storage: 'config',
      field: entry.path.join('.'),
      code: 'invalid',
      message:
        entry.code === 'custom'
          ? entry.message
          : entry.path[0] === 'steps'
            ? 'Configure at least one valid calculation step.'
            : entry.path[0] === 'parts'
              ? 'Configure at least one valid text part.'
              : 'Configure a supported operation and its settings.',
    }));
  const issues: NodeConfigurationIssue[] = [];
  if (!SET_VARIABLE_NAME_PATTERN.test(parsed.data.name))
    issues.push({
      storage: 'config',
      field: 'name',
      code: 'invalid',
      message: parsed.data.name
        ? 'Use a variable name starting with a letter or underscore, with up to 100 letters, digits or underscores.'
        : 'Enter a variable name.',
    });
  const inputs = variableBindingInputs(config, kinds);
  for (const [key, input] of Object.entries(inputs)) {
    for (const message of validateWorkflowBinding(bindings[key], input))
      issues.push({ storage: 'binding', field: key, code: 'invalid', message });
    const binding = bindings[key];
    if (binding?.kind === 'LITERAL' && Object.hasOwn(binding, 'value')) {
      const value = binding.value;
      if (
        (typeof value === 'string' && /\p{Cs}/u.test(value)) ||
        (typeof value === 'number' && !Number.isFinite(value)) ||
        (['string', 'number', 'boolean'].includes(typeof value) &&
          goJsonBytes(value) > SET_VARIABLE_MAX_VALUE_BYTES)
      )
        issues.push({
          storage: 'binding',
          field: key,
          code: 'invalid',
          message: 'Enter valid text or a finite scalar within the 64 KiB value limit.',
        });
    }
  }
  if (Object.keys(bindings).some((key) => !Object.hasOwn(inputs, key)))
    issues.push({
      storage: 'config',
      field: 'operation',
      code: 'unknown',
      message: 'Configure the operation again to remove unsupported values.',
    });
  return issues;
}
export function newSetVariableValues(operation: VariableOperation = 'ASSIGN'): VariableValues {
  const base = { name: '', scope: 'FLOW', operation };
  if (operation === 'CALCULATE')
    return {
      config: {
        ...base,
        initialInputKey: 'initial',
        steps: [{ operator: 'ADD', inputKey: 'operand1' }],
      },
      bindings: { initial: { kind: 'LITERAL', value: 0 }, operand1: { kind: 'LITERAL', value: 0 } },
    };
  if (operation === 'BUILD_TEXT')
    return {
      config: { ...base, parts: [{ inputKey: 'part1' }] },
      bindings: { part1: { kind: 'LITERAL', value: '' } },
    };
  return {
    config: { ...base, ...(operation === 'CONVERT' ? { targetType: 'number' } : {}) },
    bindings: { value: { kind: 'LITERAL', value: '' } },
  };
}
export function addVariableRow(values: VariableValues): VariableValues {
  const parsed = variableConfigShape.safeParse(values.config);
  if (!parsed.success) return values;
  const config = parsed.data;
  const keys = variableInputKeys(config);
  if (
    keys.length >= WORKFLOW_INPUT_MAX_FIELDS ||
    (config.operation !== 'CALCULATE' && config.operation !== 'BUILD_TEXT')
  )
    return values;
  const prefix = config.operation === 'CALCULATE' ? 'operand' : 'part';
  let next = 1;
  while (keys.includes(prefix + next) || Object.hasOwn(values.bindings, prefix + next)) next++;
  const inputKey = prefix + next;
  return {
    config:
      config.operation === 'CALCULATE'
        ? { ...config, steps: [...config.steps, { operator: 'ADD', inputKey }] }
        : { ...config, parts: [...config.parts, { inputKey }] },
    bindings: {
      ...values.bindings,
      [inputKey]: { kind: 'LITERAL', value: config.operation === 'CALCULATE' ? 0 : '' },
    },
  };
}
export function editVariableRow(
  values: VariableValues,
  index: number,
  direction: -1 | 0 | 1,
): VariableValues {
  const parsed = variableConfigShape.safeParse(values.config);
  if (
    !parsed.success ||
    (parsed.data.operation !== 'CALCULATE' && parsed.data.operation !== 'BUILD_TEXT')
  )
    return values;
  const config = parsed.data;
  const rows = config.operation === 'CALCULATE' ? [...config.steps] : [...config.parts];
  const selected = rows[index];
  if (
    !selected ||
    (direction === 0 && rows.length === 1) ||
    index + direction < 0 ||
    index + direction >= rows.length
  )
    return values;
  const bindings = { ...values.bindings };
  if (direction === 0) {
    rows.splice(index, 1);
    delete bindings[selected.inputKey];
  } else [rows[index], rows[index + direction]] = [rows[index + direction]!, selected];
  return {
    config: { ...config, [config.operation === 'CALCULATE' ? 'steps' : 'parts']: rows },
    bindings,
  };
}
