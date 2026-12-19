import type { WorkflowBinding, WorkflowDocument } from '@domain/project/project';
import type { JsonValue } from '@shared/types/json-value';
import type { NodeDefinition, BindingInputDefinition } from '@domain/workflow/node-definition';
import type { WorkflowInputField } from '@domain/workflow/workflow-inputs';
import {
  callApiBindingInputs,
  callApiConfigWithinEnvelope,
  jsonScalarLeaves,
  resolveCallApiPointer,
  type CallApiBody,
  type CallApiConfig,
} from '@domain/workflow/call-api';
import { validateWorkflowBinding } from '@domain/workflow/workflow-binding';
import { CALL_API_JSON_INDENT } from '@domain/workflow/call-api.constants';
import { BindingSourceField } from './BindingSourceField';
import { InfoTooltip } from '@presentation/components/ui/info-tooltip';
import { Button } from '@presentation/components/ui/button';

export const httpControl =
  'mt-1 h-9 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary';
export interface RequestFieldProps {
  config: Record<string, JsonValue>;
  inputs?: Record<string, BindingInputDefinition>;
  bindings: Record<string, WorkflowBinding>;
  definition: NodeDefinition;
  workflow: WorkflowDocument;
  inputSchema: JsonValue;
  nodeId: string;
  catalog: readonly NodeDefinition[];
  setBinding(key: string, value: WorkflowBinding | undefined): void;
  addInput(field: WorkflowInputField): void;
}
export function RequestBinding({
  field,
  title,
  help,
  stringOnly = false,
  errors = [],
  ...props
}: RequestFieldProps & {
  field: string;
  title: string;
  help?: string;
  stringOnly?: boolean;
  errors?: string[];
}) {
  const derived =
    props.inputs?.[field] ??
    callApiBindingInputs(props.config, props.definition.callApi!.bindingKinds)[field];
  const input: BindingInputDefinition = derived ?? {
    name: field,
    required: true,
    ...(stringOnly ? { valueSchema: { type: 'string' as const, minLength: 1 } } : {}),
    bindingKinds: props.definition.callApi!.bindingKinds,
  };
  return (
    <BindingSourceField
      key={field}
      id={`http-${field}`}
      title={title}
      description={help}
      input={input}
      binding={props.bindings[field]}
      workflow={props.workflow}
      workflowInputSchema={props.inputSchema}
      consumerNodeId={props.nodeId}
      catalog={props.catalog}
      maskLiteral={title === 'Credential'}
      errors={[...errors, ...validateWorkflowBinding(props.bindings[field], input)]}
      onChange={(binding) => props.setBinding(field, binding)}
      onCreateWorkflowInput={props.addInput}
    />
  );
}
export function RequestRows({
  rows,
  onChange,
  allocate,
  multipart = false,
  ...props
}: RequestFieldProps & {
  rows: Array<{ name: string; inputKey: string; type?: 'TEXT' | 'ARTIFACT' }>;
  onChange(rows: Array<{ name: string; inputKey: string; type?: 'TEXT' | 'ARTIFACT' }>): void;
  allocate(): string;
  multipart?: boolean;
}) {
  return (
    <div className="space-y-3">
      {rows.map((row, index) => (
        <div key={row.inputKey} className="space-y-3 rounded-lg border border-border p-3 text-sm">
          <div className="flex items-end gap-2">
            <label className="min-w-0 flex-1 text-xs">
              Field name
              <input
                aria-label={`Field ${index + 1} name`}
                className={httpControl}
                value={row.name}
                onChange={(e) =>
                  onChange(rows.map((r, i) => (i === index ? { ...r, name: e.target.value } : r)))
                }
              />
            </label>
            {multipart && (
              <label className="text-xs">
                Type
                <select
                  aria-label={`Field ${index + 1} type`}
                  className={httpControl}
                  value={row.type}
                  onChange={(e) =>
                    onChange(
                      rows.map((r, i) =>
                        i === index ? { ...r, type: e.target.value as 'TEXT' | 'ARTIFACT' } : r,
                      ),
                    )
                  }
                >
                  <option value="TEXT">Text</option>
                  <option value="ARTIFACT">Artifact</option>
                </select>
              </label>
            )}
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Move field ${index + 1} up`}
              disabled={index === 0}
              onClick={() => {
                const next = [...rows];
                [next[index - 1], next[index]] = [next[index], next[index - 1]];
                onChange(next);
              }}
            >
              ↑
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove field ${index + 1}`}
              onClick={() => {
                onChange(rows.filter((_, i) => i !== index));
                props.setBinding(row.inputKey, undefined);
              }}
            >
              Remove
            </Button>
          </div>
          <RequestBinding
            {...props}
            field={row.inputKey}
            title={row.type === 'ARTIFACT' ? 'Managed artifact' : 'Value'}
            stringOnly={row.type === 'ARTIFACT'}
            help={
              row.type === 'ARTIFACT'
                ? 'Use Screenshot → artifactId, or a string variable carrying a managed artifact from this run and device. Host paths and arbitrary files cannot be uploaded.'
                : 'Use a literal, workflow input, previous output, Flow variable or Run-group variable. Values are encoded by Runtime.'
            }
          />
        </div>
      ))}
      <Button
        variant="secondary"
        size="sm"
        onClick={() =>
          onChange([
            ...rows,
            { name: '', inputKey: allocate(), ...(multipart ? { type: 'TEXT' as const } : {}) },
          ])
        }
      >
        Add field
      </Button>
    </div>
  );
}
export function JsonRequestBody({
  body,
  onChange,
  allocate,
  onInvalid,
  jsonText,
  onJsonText,
  ...props
}: RequestFieldProps & {
  jsonText: string;
  onJsonText(text: string): void;
  body: Extract<CallApiBody, { type: 'JSON' }>;
  onChange(body: CallApiBody): void;
  allocate(): string;
  onInvalid(invalid: boolean): void;
}) {
  const leaves = jsonScalarLeaves(body.template);
  const unused = leaves.filter((pointer) => !body.slots.some((slot) => slot.pointer === pointer));
  const updateJsonText = (text: string) => {
    onJsonText(text);
    try {
      const template = JSON.parse(text) as JsonValue;
      if (!callApiConfigWithinEnvelope({ ...props.config, body: { ...body, template } })) {
        onInvalid(true);
        return;
      }
      onInvalid(false);
      onChange({ ...body, template });
    } catch {
      onInvalid(true);
    }
  };
  return (
    <div className="space-y-3">
      <div className="text-xs">
        JSON template{' '}
        <InfoTooltip label="JSON template">
          Enter valid JSON, then bind individual scalar fields below. Keep null/objects/arrays as
          literals. Bindings use JSON Pointer, not expressions. Array positions must be reviewed
          after reordering. The request configuration is limited to 64 KiB and the JSON template to
          16 levels. Tab inserts two spaces; Shift+Tab moves focus to the previous control.
        </InfoTooltip>
        <textarea
          aria-label="JSON template"
          className={`${httpControl} min-h-40 font-mono`}
          value={jsonText}
          onChange={(e) => updateJsonText(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key !== 'Tab' ||
              e.shiftKey ||
              e.ctrlKey ||
              e.metaKey ||
              e.altKey ||
              e.nativeEvent.isComposing
            )
              return;
            e.preventDefault();
            const editor = e.currentTarget;
            editor.setRangeText(
              CALL_API_JSON_INDENT,
              editor.selectionStart,
              editor.selectionEnd,
              'end',
            );
            updateJsonText(editor.value);
          }}
        />
      </div>

      <label className="block text-xs">
        Bind a field
        <select
          aria-label="Bind a JSON field"
          className={httpControl}
          value=""
          onChange={(e) => {
            if (e.target.value)
              onChange({
                ...body,
                slots: [...body.slots, { pointer: e.target.value, inputKey: allocate() }],
              });
          }}
        >
          <option value="">Choose a scalar JSON field…</option>
          {unused.map((path) => (
            <option key={path} value={path}>
              {path}
            </option>
          ))}
        </select>
      </label>
      {body.slots.map((slot, index) => (
        <div key={slot.inputKey} className="rounded border border-border p-3">
          <div className="mb-2 flex justify-between gap-2">
            <code className="break-all text-xs">{slot.pointer}</code>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove JSON binding ${index + 1}`}
              onClick={() => {
                onChange({ ...body, slots: body.slots.filter((_, i) => i !== index) });
                props.setBinding(slot.inputKey, undefined);
              }}
            >
              Remove
            </Button>
          </div>
          <RequestBinding
            {...props}
            field={slot.inputKey}
            title="Bound value"
            errors={
              resolveCallApiPointer(body.template, slot.pointer)
                ? []
                : [
                    'This JSON field no longer exists as a scalar. Restore it or remove its binding.',
                  ]
            }
          />
        </div>
      ))}
    </div>
  );
}
export function RequestBodyEditor({
  body,
  onChange,
  allocate,
  onInvalid,
  jsonText,
  onJsonText,
  ...props
}: RequestFieldProps & {
  jsonText: string;
  onJsonText(text: string): void;
  body: CallApiConfig['body'];
  onChange(body: CallApiBody): void;
  allocate(): string;
  onInvalid(invalid: boolean): void;
}) {
  if (body.type === 'JSON')
    return (
      <JsonRequestBody
        {...props}
        body={body}
        onChange={onChange}
        allocate={allocate}
        onInvalid={onInvalid}
        jsonText={jsonText}
        onJsonText={onJsonText}
      />
    );
  if (body.type === 'NONE')
    return <p className="text-xs text-muted-foreground">This request sends no body.</p>;
  return (
    <div className="space-y-4">
      <RequestRows
        {...props}
        rows={body.fields}
        multipart={body.type === 'MULTIPART'}
        allocate={allocate}
        onChange={(fields) =>
          onChange(
            body.type === 'FORM'
              ? { ...body, fields: fields.map(({ name, inputKey }) => ({ name, inputKey })) }
              : { ...body, fields: fields.map((r) => ({ ...r, type: r.type ?? 'TEXT' })) },
          )
        }
      />
      {body.type === 'MULTIPART' && (
        <div className="block text-xs">
          After confirmed upload{' '}
          <InfoTooltip label="After confirmed upload">
            Keep follows normal local retention. Release schedules local removal only after complete
            2xx transfer and a confirmed successful checkpoint. It does not prove remote archival or
            delete remote files.
          </InfoTooltip>
          <select
            aria-label="After confirmed upload"
            className={httpControl}
            value={body.artifactRetention}
            onChange={(e) =>
              onChange({
                ...body,
                artifactRetention: e.target.value as 'KEEP' | 'RELEASE_AFTER_CONFIRM',
              })
            }
          >
            <option value="KEEP">Keep local artifacts</option>
            <option value="RELEASE_AFTER_CONFIRM">
              Release local artifacts after confirmed success
            </option>
          </select>
        </div>
      )}
    </div>
  );
}
