import { z } from 'zod';
import type { WorkflowBinding, WorkflowNode } from '@domain/project/project';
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
  SAVE_REPORT_TYPE,
  SAVE_REPORT_MAX_BYTES,
  SAVE_REPORT_TYPES,
} from './save-report.constants';

const ReportField = z.strictObject({
  name: z.string(),
  type: z.enum(SAVE_REPORT_TYPES),
  inputKey: z.string().max(NODE_FIELD_NAME_MAX_LENGTH).regex(NODE_FIELD_NAME_PATTERN),
});

// Incomplete labels remain editable without losing their values or row identity.
export const reportRowsSchema = z.strictObject({
  fields: z.array(ReportField).max(WORKFLOW_INPUT_MAX_FIELDS),
});
export type ReportField = z.infer<typeof ReportField>;

export const saveReportConfigSchema = reportRowsSchema.superRefine(({ fields }, ctx) => {
  if (fields.length === 0)
    ctx.addIssue({ code: 'custom', path: ['fields'], message: 'Add at least one report field.' });
  const names = new Set<string>();
  const keys = new Set<string>();
  fields.forEach((field, index) => {
    const message = !field.name
      ? 'Enter a field name.'
      : field.name !== field.name.trim() || /[\p{Cc}\p{Cs}]/u.test(field.name)
        ? 'Use a name without edge whitespace or control characters.'
        : Array.from(field.name).length > NODE_FIELD_NAME_MAX_LENGTH
          ? `Use at most ${NODE_FIELD_NAME_MAX_LENGTH} characters for the field name.`
          : names.has(field.name)
            ? 'Each report field needs a unique name.'
            : undefined;
    if (message) ctx.addIssue({ code: 'custom', path: ['fields', index, 'name'], message });
    if (keys.has(field.inputKey))
      ctx.addIssue({
        code: 'custom',
        path: ['fields'],
        message: 'Configure report fields again to repair duplicate field references.',
      });
    names.add(field.name);
    keys.add(field.inputKey);
  });
});

export function newSaveReportValues() {
  return {
    config: { fields: [{ name: '', type: 'string', inputKey: 'value1' }] },
    bindings: { value1: { kind: 'LITERAL', value: '' } },
  } satisfies { config: Record<string, JsonValue>; bindings: Record<string, WorkflowBinding> };
}

export function nextReportInputKey(fields: readonly ReportField[]) {
  const used = new Set(fields.map((field) => field.inputKey));
  let index = 1;
  while (used.has(`value${index}`)) index++;
  return `value${index}`;
}

export function reportInputSchema(config: Readonly<Record<string, JsonValue>>): ObjectValueSchema {
  const parsed = reportRowsSchema.safeParse(config);
  if (!parsed.success) return emptyObjectValueSchema();
  return {
    type: 'object',
    properties: Object.fromEntries(
      parsed.data.fields.map(({ inputKey, type }) => [inputKey, { type }]),
    ),
    required: parsed.data.fields.map(({ inputKey }) => inputKey),
    additionalProperties: false,
  };
}

export function reportBindingInputs(
  config: Readonly<Record<string, JsonValue>>,
  bindingKinds: BindingInputDefinition['bindingKinds'],
): Record<string, BindingInputDefinition> {
  return Object.fromEntries(
    Object.entries(reportInputSchema(config).properties).map(([name, valueSchema]) => [
      name,
      {
        name,
        required: true,
        valueSchema,
        bindingKinds: structuredClone(bindingKinds),
        acceptInteger: valueSchema.type === 'number',
      },
    ]),
  );
}

export function reportColumns(config: Readonly<Record<string, JsonValue>>) {
  const parsed = saveReportConfigSchema.safeParse(config);
  return parsed.success ? parsed.data.fields.map(({ name, type }) => ({ name, type })) : undefined;
}

export function reportColumnMismatches(
  nodes: readonly Pick<WorkflowNode, 'id' | 'type' | 'config'>[],
) {
  let baseline: string | undefined;
  const mismatches: string[] = [];
  for (const node of nodes) {
    if (node.type !== SAVE_REPORT_TYPE) continue;
    const columns = reportColumns(node.config);
    if (!columns) continue;
    const encoded = JSON.stringify(columns);
    if (baseline === undefined) baseline = encoded;
    else if (baseline !== encoded) mismatches.push(node.id);
  }
  return mismatches;
}

export function validateSaveReportConfiguration(
  config: Readonly<Record<string, JsonValue>>,
  bindings: Readonly<Record<string, WorkflowBinding>>,
  bindingKinds: BindingInputDefinition['bindingKinds'],
): NodeConfigurationIssue[] {
  const parsed = saveReportConfigSchema.safeParse(config);
  if (!parsed.success)
    return parsed.error.issues.map((entry) => ({
      storage: 'config',
      field: entry.path.join('.'),
      code: 'invalid',
      message:
        entry.code === 'custom'
          ? entry.message
          : 'Configure the report field name, type and value.',
    }));
  const issues: NodeConfigurationIssue[] = [];
  const inputs = reportBindingInputs(config, bindingKinds);
  for (const field of parsed.data.fields) {
    const binding = bindings[field.inputKey];
    for (const message of validateWorkflowBinding(binding, inputs[field.inputKey]!))
      issues.push({ storage: 'binding', field: field.inputKey, code: 'invalid', message });
    if (binding?.kind !== 'LITERAL') continue;
    const value = binding.value;
    if (
      (typeof value === 'string' && /\p{Cs}/u.test(value)) ||
      (typeof value === 'number' &&
        (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))))
    )
      issues.push({
        storage: 'binding',
        field: field.inputKey,
        code: 'invalid',
        message: 'Enter valid Unicode text or a finite, safely representable number.',
      });
  }
  if (Object.keys(bindings).some((key) => !Object.hasOwn(inputs, key)))
    issues.push({
      storage: 'config',
      field: 'fields',
      code: 'unknown',
      message: 'Configure report fields again to remove unsupported values.',
    });
  if (issues.length > 0) return issues;
  const values = Object.fromEntries(
    parsed.data.fields.map(({ name, inputKey, type }) => [
      name,
      bindings[inputKey]?.kind === 'LITERAL'
        ? bindings[inputKey]!.value
        : type === 'string'
          ? ''
          : type === 'number'
            ? 0
            : true,
    ]),
  );
  if (goJsonBytes(values) > SAVE_REPORT_MAX_BYTES)
    issues.push({
      storage: 'config',
      field: 'fields',
      code: 'invalid',
      message: 'Reduce report values to fit the 64 KiB report limit.',
    });
  return issues;
}
