/* eslint-disable no-control-regex -- HTTP contracts must reject control bytes in paths, headers and names. */
import { z } from 'zod';
import type { JsonValue } from '@shared/types/json-value';
import type { WorkflowBinding } from '@domain/project/project';
import type { BindingInputDefinition } from './node-definition';
import type { ObjectValueSchema } from '@domain/schema/object-value-schema';
import {
  CALL_API_MAX_CONFIG_BYTES,
  CALL_API_MAX_JSON_DEPTH,
  CALL_API_CONFIG_TEMPLATE_DEPTH,
  CALL_API_MAX_URL_BYTES,
  CALL_API_MAX_HEADER_BYTES,
  CALL_API_MAX_TEXT_BODY_BYTES,
  CALL_API_HEADER_NAME_PATTERN,
  CALL_API_RESERVED_HEADERS,
  CallApiMethod,
  CallApiResponseMode,
  NODE_FIELD_NAME_MAX_LENGTH,
  NODE_FIELD_NAME_PATTERN,
  WORKFLOW_INPUT_MAX_FIELDS,
} from './call-api.constants';
/** Count encoding/json's compact UTF-8 representation, without changing stored JSON. */
const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength;
function requestJsonBytes(value: unknown): number {
  let negativeZeros = 0;
  const encoded = JSON.stringify(value, (_key, child: unknown) => {
    if (Object.is(child, -0)) negativeZeros++;
    return child;
  });
  // Go escapes these characters as six ASCII bytes. JSON.stringify normalizes -0 to 0.
  const escaped = encoded.replace(
    /[<>&\u2028\u2029]/g,
    (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'),
  );
  return utf8Bytes(escaped) + negativeZeros;
}

/** Preserve row order and duplicates while matching net/url.QueryEscape. */
function requestForm(rows: Array<[string, string]>): string {
  return new URLSearchParams(rows).toString().replace(/\*/g, '%2A').replace(/%7E/g, '~');
}

const validUnicode = (value: string) => !/[\uD800-\uDFFF]/u.test(value);
const Text = z.string().refine(validUnicode, 'Enter valid Unicode text');
const InputKey = z.string().max(NODE_FIELD_NAME_MAX_LENGTH).regex(NODE_FIELD_NAME_PATTERN);
const Name = Text.min(1)
  .max(NODE_FIELD_NAME_MAX_LENGTH)
  .refine(
    (value) => !/[\u0000-\u001f\u007f]/.test(value),
    'Names cannot contain control characters',
  );
const ValueRow = z.strictObject({ name: Name, inputKey: InputKey });
const Authorization = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('NONE') }),
  z.strictObject({ type: z.literal('BEARER'), inputKey: InputKey }),
  z.strictObject({
    type: z.literal('API_KEY'),
    name: Name,
    placement: z.enum(['HEADER', 'QUERY']),
    inputKey: InputKey,
  }),
]);
const Body = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('NONE') }),
  z.strictObject({
    type: z.literal('JSON'),
    template: z.custom<JsonValue>().transform((value) => structuredClone(value)),
    slots: z.array(z.strictObject({ pointer: Text, inputKey: InputKey })),
  }),
  z.strictObject({ type: z.literal('FORM'), fields: z.array(ValueRow) }),
  z.strictObject({
    type: z.literal('MULTIPART'),
    fields: z.array(
      ValueRow.extend({
        type: z.enum(['TEXT', 'ARTIFACT']),
      }),
    ),
    artifactRetention: z.enum(['KEEP', 'RELEASE_AFTER_CONFIRM']),
  }),
]);

const ResponseField = z.strictObject({
  name: InputKey,
  pointer: Text.refine(
    (value) => value.startsWith('/') && !/~(?![01])/.test(value),
    'Enter a JSON Pointer',
  ),
  type: z.enum(['string', 'integer', 'number', 'boolean']),
  required: z.boolean(),
  defaultValue: z
    .union([
      Text,
      z.number().finite().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
      z.boolean(),
    ])
    .optional(),
});

export const CALL_API_BASE_OUTPUTS = [
  'statusCode',
  'httpOk',
  'responseText',
  'responseTruncated',
  'uploadedBytes',
] as const;

export function isCallApiOrigin(value: string): boolean {
  if (!validUnicode(value) || /[\u0000-\u0020\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !!url.hostname &&
      (!url.port || Number(url.port) > 0) &&
      !url.username &&
      !url.password &&
      url.origin === value &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

/** Bound work before recursive Zod parsing/canonicalization, including malformed templates. */
export function callApiConfigWithinEnvelope(config: unknown): boolean {
  const stack = [{ value: config, depth: 1 }];
  const seen = new Set<object>();
  let bytes = 0;
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (value !== null && typeof value === 'object') {
      if (
        !Array.isArray(value) &&
        Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null
      )
        return false;
      if (depth > CALL_API_MAX_JSON_DEPTH + CALL_API_CONFIG_TEMPLATE_DEPTH || seen.has(value))
        return false;
      seen.add(value);
      const entries = Object.entries(value);
      if (entries.length > CALL_API_MAX_CONFIG_BYTES) return false;
      bytes += 2 + Math.max(0, entries.length - 1);
      for (const [key, child] of entries) {
        if (!Array.isArray(value)) {
          if (!validUnicode(key)) return false;
          bytes += requestJsonBytes(key) + 1;
        }
        stack.push({ value: child, depth: depth + 1 });
      }
    } else {
      if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) return false;
      if (typeof value === 'string' && !validUnicode(value)) return false;
      if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
      )
        return false;
      bytes += requestJsonBytes(value);
    }
    if (bytes > CALL_API_MAX_CONFIG_BYTES) return false;
  }
  return true;
}

const ConfigShape = z.strictObject({
  method: z.enum(CallApiMethod),
  origin: Text.refine(isCallApiOrigin, 'Enter a canonical HTTPS origin'),
  query: z.array(ValueRow),
  headers: z.array(ValueRow),
  authorization: Authorization,
  body: Body,
  responseMode: z.enum(CallApiResponseMode),
  responseFields: z.array(ResponseField).optional(),
});
export type CallApiConfig = z.infer<typeof ConfigShape>;

export type CallApiInputLocation =
  | 'path'
  | 'query'
  | 'header'
  | 'bearer'
  | 'apiKeyQuery'
  | 'apiKeyHeader'
  | 'json'
  | 'form'
  | 'text'
  | 'artifact';
export type CallApiInput = { location: CallApiInputLocation; path: Array<string | number> };

export function callApiInputs(config: CallApiConfig): Map<string, CallApiInput> {
  const fields = new Map<string, CallApiInput>([['requestPath', { location: 'path', path: [] }]]);
  const rows = (
    values: Array<{ inputKey: string }>,
    location: CallApiInputLocation,
    path: string[],
  ) =>
    values.forEach(({ inputKey }, i) =>
      fields.set(inputKey, { location, path: [...path, i, 'inputKey'] }),
    );
  rows(config.query, 'query', ['query']);
  rows(config.headers, 'header', ['headers']);
  if (config.authorization.type !== 'NONE')
    fields.set(config.authorization.inputKey, {
      location:
        config.authorization.type === 'BEARER'
          ? 'bearer'
          : config.authorization.placement === 'HEADER'
            ? 'apiKeyHeader'
            : 'apiKeyQuery',
      path: ['authorization', 'inputKey'],
    });
  if (config.body.type === 'JSON') rows(config.body.slots, 'json', ['body', 'slots']);
  else if (config.body.type === 'FORM') rows(config.body.fields, 'form', ['body', 'fields']);
  else if (config.body.type === 'MULTIPART')
    config.body.fields.forEach((field, i) =>
      fields.set(field.inputKey, {
        location: field.type === 'ARTIFACT' ? 'artifact' : 'text',
        path: ['body', 'fields', i, 'inputKey'],
      }),
    );
  return fields;
}

export function callApiAcceptsType(location: CallApiInputLocation, type: unknown): boolean {
  const scalar = type === 'string' || type === 'number' || type === 'integer' || type === 'boolean';
  return ['path', 'bearer', 'apiKeyQuery', 'apiKeyHeader', 'artifact'].includes(location)
    ? type === 'string'
    : scalar;
}

export function isCallApiValueValid(value: unknown, location: CallApiInputLocation): boolean {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
    return false;
  if (!callApiAcceptsType(location, typeof value)) return false;
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
  )
    return false;
  if (typeof value === 'string' && !validUnicode(value)) return false;
  if (location === 'path')
    return (
      typeof value === 'string' &&
      value.startsWith('/') &&
      !value.startsWith('//') &&
      !/[\\?#\u0000-\u001f\u007f]/.test(value)
    );
  if (location === 'bearer')
    return typeof value === 'string' && value.length > 0 && !/[\s\u0000-\u001f\u007f]/u.test(value);
  if (location === 'apiKeyQuery' || location === 'artifact')
    return typeof value === 'string' && value.length > 0;
  if (location === 'apiKeyHeader' && (typeof value !== 'string' || !value.length)) return false;
  return (
    !['header', 'apiKeyHeader'].includes(location) ||
    !/[\u0000-\u0008\u000a-\u001f\u007f]/.test(String(value))
  );
}

/** Own properties only; no evaluation, implicit array indices or prototype traversal. */
export function resolveCallApiPointer(
  template: unknown,
  pointer: string,
): { value: unknown } | undefined {
  if (!pointer.startsWith('/')) return;
  let value: unknown = template;
  for (const encoded of pointer.slice(1).split('/')) {
    if (/~(?![01])/.test(encoded)) return;
    const key = encoded.replace(/~1/g, '/').replace(/~0/g, '~');
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return;
    if (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) return;
    value = (value as Record<string, unknown>)[key];
  }
  return value === null || typeof value !== 'object' ? { value } : undefined;
}

export const CallApiConfigContract = z
  .unknown()
  .superRefine((value, ctx) => {
    if (!callApiConfigWithinEnvelope(value))
      ctx.addIssue({ code: 'custom', message: 'Request config exceeds its safe JSON envelope' });
  })
  .pipe(
    ConfigShape.superRefine((config, ctx) => {
      const issue = (path: Array<string | number>, message: string) =>
        ctx.addIssue({ code: 'custom', path, message });
      const outputNames = new Set<string>(CALL_API_BASE_OUTPUTS);
      for (const [index, field] of (config.responseFields ?? []).entries()) {
        const path = ['responseFields', index];
        if (outputNames.has(field.name))
          issue([...path, 'name'], 'Choose a unique response output name');
        outputNames.add(field.name);
        const hasDefault = Object.hasOwn(field, 'defaultValue');
        if (field.required ? hasDefault : !hasDefault)
          issue(
            [...path, 'defaultValue'],
            field.required
              ? 'Required fields cannot have a default'
              : 'Provide a typed default for an optional field',
          );
        if (
          hasDefault &&
          !(field.type === 'integer'
            ? typeof field.defaultValue === 'number' && Number.isSafeInteger(field.defaultValue)
            : typeof field.defaultValue === field.type)
        )
          issue([...path, 'defaultValue'], 'Default must match the response output type');
      }
      if (
        CALL_API_BASE_OUTPUTS.length + (config.responseFields?.length ?? 0) >
        WORKFLOW_INPUT_MAX_FIELDS
      )
        issue(['responseFields'], 'Response outputs exceed the shared field budget');
      if (['GET', 'HEAD'].includes(config.method) && config.body.type !== 'NONE')
        issue(['body'], 'This method requires No body');
      const keys = new Set(['requestPath']);
      const declared: Array<{ inputKey: string; path: Array<string | number> }> = [];
      for (const group of ['query', 'headers'] as const)
        config[group].forEach((r, i) =>
          declared.push({ inputKey: r.inputKey, path: [group, i, 'inputKey'] }),
        );
      if (config.authorization.type !== 'NONE')
        declared.push({
          inputKey: config.authorization.inputKey,
          path: ['authorization', 'inputKey'],
        });
      const bodyRows =
        config.body.type === 'JSON'
          ? config.body.slots
          : config.body.type === 'NONE'
            ? []
            : config.body.fields;
      bodyRows.forEach((r, i) =>
        declared.push({
          inputKey: r.inputKey,
          path: ['body', config.body.type === 'JSON' ? 'slots' : 'fields', i, 'inputKey'],
        }),
      );
      for (const { inputKey, path } of declared) {
        if (keys.has(inputKey)) issue(path, 'Each request field needs a distinct input key');
        keys.add(inputKey);
      }
      if (
        keys.size > WORKFLOW_INPUT_MAX_FIELDS ||
        config.query.length + config.headers.length + bodyRows.length > WORKFLOW_INPUT_MAX_FIELDS
      )
        issue([], 'Request exceeds the shared field budget');
      const headers = new Set<string>();
      config.headers.forEach(({ name }, i) => {
        const lower = name.toLowerCase();
        if (
          !CALL_API_HEADER_NAME_PATTERN.test(name) ||
          CALL_API_RESERVED_HEADERS.has(lower) ||
          lower.startsWith('proxy-') ||
          headers.has(lower)
        )
          issue(['headers', i, 'name'], 'Choose a unique header not managed by Runtime');
        headers.add(lower);
      });
      const auth = config.authorization;
      if (auth.type === 'API_KEY') {
        const lower = auth.name.toLowerCase();
        if (
          auth.placement === 'HEADER'
            ? !CALL_API_HEADER_NAME_PATTERN.test(auth.name) ||
              CALL_API_RESERVED_HEADERS.has(lower) ||
              lower.startsWith('proxy-') ||
              headers.has(lower)
            : config.query.some((r) => r.name === auth.name)
        )
          issue(['authorization', 'name'], 'API key name conflicts with the request');
      }
      if (config.body.type === 'JSON') {
        const pointers = new Set<string>();
        config.body.slots.forEach(({ pointer }, i) => {
          if (
            pointers.has(pointer) ||
            !resolveCallApiPointer(
              config.body.type === 'JSON' ? config.body.template : null,
              pointer,
            )
          )
            issue(['body', 'slots', i, 'pointer'], 'Select an existing scalar JSON value once');
          pointers.add(pointer);
        });
      }
    }),
  );

/** Named fields are guaranteed on success, including optional fields with typed defaults. */
export function callApiResponseOutputs(config: unknown): Map<string, string> {
  const parsed = CallApiConfigContract.safeParse(config);
  return new Map(
    parsed.success
      ? (parsed.data.responseFields ?? []).map((field) => [field.name, field.type])
      : [],
  );
}

/** Check known literal components only. Dynamic values are checked again by Runtime. */
export function callApiLiteralBudgetsValid(
  config: CallApiConfig,
  bindings: Record<string, unknown>,
): boolean {
  const known = (key: string): string | number | boolean | undefined => {
    const b = bindings[key];
    const value =
      b !== null && typeof b === 'object' && 'kind' in b && b.kind === 'LITERAL' && 'value' in b
        ? b.value
        : undefined;
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? value
      : undefined;
  };
  const knownText = (key: string) => String(known(key) ?? '');
  for (const [key, field] of callApiInputs(config)) {
    const value = known(key);
    // The binding pass owns these errors; do not encode a malformed scalar here.
    if (value !== undefined && !isCallApiValueValid(value, field.location)) return true;
  }
  const params: Array<[string, string]> = config.query.map((r) => [r.name, knownText(r.inputKey)]);
  const auth = config.authorization;
  if (auth.type === 'API_KEY' && auth.placement === 'QUERY')
    params.push([auth.name, knownText(auth.inputKey)]);
  const path = known('requestPath');
  const encodedPath =
    typeof path === 'string'
      ? path
          .split('/')
          .map((segment) =>
            encodeURIComponent(segment)
              .replace(
                /[!'()*]/g,
                (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase(),
              )
              .replace(/%(24|26|2B|3A|3D|40)/g, decodeURIComponent),
          )
          .join('/')
      : '/';
  const query = requestForm(params);
  if (utf8Bytes(config.origin + encodedPath + (query ? '?' + query : '')) > CALL_API_MAX_URL_BYTES)
    return false;
  let headers = 2;
  for (const r of config.headers) headers += utf8Bytes(`${r.name}: ${knownText(r.inputKey)}\r\n`);
  if (auth.type === 'BEARER')
    headers += utf8Bytes(`Authorization: Bearer ${knownText(auth.inputKey)}\r\n`);
  if (auth.type === 'API_KEY' && auth.placement === 'HEADER')
    headers += utf8Bytes(`${auth.name}: ${knownText(auth.inputKey)}\r\n`);
  if (headers > CALL_API_MAX_HEADER_BYTES) return false;
  if (config.body.type === 'FORM') {
    const fields = requestForm(
      config.body.fields.map((r) => [r.name, String(known(r.inputKey) ?? '')]),
    );
    if (utf8Bytes(fields) > CALL_API_MAX_TEXT_BODY_BYTES) return false;
  }
  if (config.body.type === 'JSON') {
    const template = structuredClone(config.body.template);
    for (const slot of config.body.slots) {
      const keys = slot.pointer
        .slice(1)
        .split('/')
        .map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
      let object: unknown = template;
      for (const key of keys.slice(0, -1)) object = (object as Record<string, unknown>)[key];
      Object.defineProperty(object, keys[keys.length - 1], {
        value: known(slot.inputKey) ?? 0,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    if (requestJsonBytes(template) > CALL_API_MAX_TEXT_BODY_BYTES) return false;
  }
  if (config.body.type === 'MULTIPART') {
    const minimumTextBytes = config.body.fields.reduce(
      (bytes, field) =>
        bytes +
        utf8Bytes(field.name) +
        (field.type === 'TEXT' ? utf8Bytes(String(known(field.inputKey) ?? '')) : 0),
      0,
    );
    if (minimumTextBytes > CALL_API_MAX_TEXT_BODY_BYTES) return false;
  }
  return requestJsonBytes(config) <= CALL_API_MAX_CONFIG_BYTES;
}

export function newCallApiConfig(): Record<string, JsonValue> {
  return {
    method: 'POST',
    origin: '',
    query: [],
    headers: [],
    authorization: { type: 'NONE' },
    body: { type: 'NONE' },
    responseMode: 'REQUIRE_2XX',
  };
}

export function callApiBindingInputs(
  config: Readonly<Record<string, JsonValue>>,
  kinds: BindingInputDefinition['bindingKinds'],
): Record<string, BindingInputDefinition> {
  const parsed = requestConfigSchema.safeParse(withoutResponseFields(config));
  const inputs: Record<string, BindingInputDefinition> = {
    requestPath: {
      name: 'requestPath',
      required: true,
      valueSchema: { type: 'string', minLength: 1 },
      bindingKinds: structuredClone(kinds),
    },
  };
  if (!parsed.success) return inputs;
  for (const [name, { location }] of callApiInputs(parsed.data)) {
    const stringOnly = !callApiAcceptsType(location, 'number');
    inputs[name] = {
      name,
      required: true,
      ...(stringOnly ? { valueSchema: { type: 'string' as const, minLength: 1 } } : {}),
      bindingKinds: structuredClone(kinds),
    };
  }
  return inputs;
}

export function callApiOutputSchema(
  config: Readonly<Record<string, JsonValue>>,
  base: ObjectValueSchema,
): ObjectValueSchema {
  const schema = structuredClone(base);
  for (const [name, type] of callApiResponseOutputs(config)) {
    if (type === 'string' || type === 'integer' || type === 'number' || type === 'boolean') {
      schema.properties[name] = { type };
      schema.required.push(name);
    }
  }
  return schema;
}

export function validateCallApiConfiguration(
  config: Record<string, JsonValue>,
  bindings: Record<string, WorkflowBinding>,
) {
  const parsed = CallApiConfigContract.safeParse(config);
  const issues: Array<{
    field: string;
    storage: 'config' | 'binding';
    code: 'invalid';
    message: string;
  }> = [];
  if (!parsed.success)
    return parsed.error.issues.map((issue) => ({
      field: issue.path.join('.'),
      storage: 'config' as const,
      code: 'invalid' as const,
      message: friendlyRequestIssue(
        issue.path,
        issue.code === 'custom' ? issue.message : 'Complete this setting with a supported value.',
      ),
    }));
  for (const [key, input] of callApiInputs(parsed.data)) {
    const binding = bindings[key];
    if (binding?.kind === 'LITERAL' && !isCallApiValueValid(binding.value, input.location))
      issues.push({
        field: key,
        storage: 'binding',
        code: 'invalid',
        message:
          input.location === 'path'
            ? 'Enter a decoded path starting with one slash, without query or fragment.'
            : 'Enter a supported value for this request field.',
      });
  }
  if (!callApiLiteralBudgetsValid(parsed.data, bindings))
    issues.push({
      field: 'body',
      storage: 'config',
      code: 'invalid',
      message: 'Request values exceed the HTTP size limit.',
    });
  return issues;
}

export function callApiActiveDraft(
  config: Record<string, JsonValue>,
  bindings: Record<string, WorkflowBinding>,
) {
  const parsed = requestConfigSchema.safeParse(withoutResponseFields(config));
  if (!parsed.success)
    return { config: structuredClone(config), bindings: structuredClone(bindings) };
  const keys = new Set(callApiInputs(parsed.data).keys());
  return {
    config: structuredClone(config),
    bindings: Object.fromEntries(
      Object.entries(bindings)
        .filter(([key]) => keys.has(key))
        .map(([key, value]) => [key, structuredClone(value)]),
    ),
  };
}

export function jsonScalarLeaves(template: JsonValue): string[] {
  if (!callApiConfigWithinEnvelope({ body: { template } })) return [];
  const visit = (value: JsonValue, prefix: string): string[] => {
    if (value === null || typeof value !== 'object') return prefix ? [prefix] : [];
    return Object.entries(value).flatMap(([key, child]) =>
      visit(child, prefix + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1')),
    );
  };
  return visit(template, '');
}

const EditorRow = ValueRow.extend({ name: z.string() });
const requestConfigSchema = ConfigShape.omit({ responseFields: true }).extend({
  origin: z.string(),
  query: z.array(EditorRow),
  headers: z.array(EditorRow),
  authorization: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('NONE') }),
    z.strictObject({ type: z.literal('BEARER'), inputKey: InputKey }),
    z.strictObject({
      type: z.literal('API_KEY'),
      name: z.string(),
      placement: z.enum(['HEADER', 'QUERY']),
      inputKey: InputKey,
    }),
  ]),
  body: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('NONE') }),
    z.strictObject({
      type: z.literal('JSON'),
      template: z.custom<JsonValue>(),
      slots: z.array(z.strictObject({ pointer: z.string(), inputKey: InputKey })),
    }),
    z.strictObject({ type: z.literal('FORM'), fields: z.array(EditorRow) }),
    z.strictObject({
      type: z.literal('MULTIPART'),
      fields: z.array(EditorRow.extend({ type: z.enum(['TEXT', 'ARTIFACT']) })),
      artifactRetention: z.enum(['KEEP', 'RELEASE_AFTER_CONFIRM']),
    }),
  ]),
});
function withoutResponseFields(config: Readonly<Record<string, JsonValue>>) {
  const next = { ...config };
  delete next.responseFields;
  return next;
}
export function callApiRequestConfig(config: Readonly<Record<string, JsonValue>>) {
  const parsed = requestConfigSchema.safeParse(withoutResponseFields(config));
  return parsed.success ? parsed.data : undefined;
}
export function nextCallApiKey(bindings: Readonly<Record<string, WorkflowBinding>>): string {
  let n = 1;
  while (Object.hasOwn(bindings, `value${n}`)) n++;
  return `value${n}`;
}
export type CallApiBody = CallApiConfig['body'];
export type CallApiAuth = CallApiConfig['authorization'];
export type CallApiResponseField = NonNullable<CallApiConfig['responseFields']>[number];

function friendlyRequestIssue(path: PropertyKey[], message: string): string {
  const titles: Record<string, string> = {
    origin: 'Server origin',
    method: 'Method',
    query: 'Query field',
    headers: 'Header',
    authorization: 'Authorization',
    body: 'Body',
    responseFields: 'Response output',
    responseMode: 'HTTP status policy',
    name: 'Name',
    pointer: 'JSON Pointer',
    inputKey: 'Value source',
    defaultValue: 'Default',
    template: 'JSON template',
  };
  const label = path
    .map((key) =>
      typeof key === 'number' ? String(key + 1) : (titles[String(key)] ?? String(key)),
    )
    .join(' · ');
  return `${label || 'Request'}: ${message}`;
}
