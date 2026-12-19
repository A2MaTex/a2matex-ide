import { useEffect, useId, useRef } from 'react';
import type { WorkflowDocument } from '@domain/project/project';
import type { NodeDefinition } from '@domain/workflow/node-definition';
import { bindingInputsFor, inputSchemaFor } from '@domain/workflow/node-definition';
import type {
  NodeConfigurationDraft,
  NodeConfigurationIssue,
} from '@domain/workflow/node-configuration-draft';
import { addWorkflowInputField } from '@domain/workflow/workflow-inputs';
import {
  newSaveReportValues,
  nextReportInputKey,
  reportRowsSchema,
  reportColumnMismatches,
  type ReportField,
} from '@domain/workflow/save-report';
import {
  SAVE_REPORT_COLUMNS_MESSAGE,
  SAVE_REPORT_TYPES,
} from '@domain/workflow/save-report.constants';
import { WORKFLOW_INPUT_MAX_FIELDS } from '@domain/workflow/call-api.constants';
import type { JsonValue } from '@shared/types/json-value';
import { InfoTooltip } from '@presentation/components/ui/info-tooltip';
import { Button } from '@presentation/components/ui/button';
import { BindingSourceField } from './BindingSourceField';

const controlClass =
  'h-9 w-full min-w-0 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary';
const typeLabels = { string: 'Text', number: 'Number', boolean: 'Boolean' };

export function SaveReportConfiguration({
  draft,
  definition,
  workflow,
  catalog,
  inputSchema,
  disabled,
  issues,
  onChange,
}: {
  draft: NodeConfigurationDraft;
  definition: NodeDefinition;
  workflow: WorkflowDocument;
  catalog: readonly NodeDefinition[];
  inputSchema: JsonValue;
  disabled: boolean;
  issues: readonly NodeConfigurationIssue[];
  onChange(draft: NodeConfigurationDraft, schema: JsonValue): void;
}) {
  const id = useId();
  const focusKey = useRef<string | null>(null);
  useEffect(() => {
    if (focusKey.current !== null) {
      document.getElementById(`${id}-${focusKey.current || 'add'}`)?.focus();
      focusKey.current = null;
    }
  }, [id, draft.config]);
  const parsed = reportRowsSchema.safeParse(draft.config);
  const fields = parsed.success ? parsed.data.fields : undefined;
  const editable = fields && new Set(fields.map((field) => field.inputKey)).size === fields.length;
  const update = (next: NodeConfigurationDraft, schema = inputSchema) =>
    onChange(
      {
        ...next,
        inputSchema: inputSchemaFor(definition, next.config)!,
        bindingInputs: bindingInputsFor(definition, next.config),
      },
      schema,
    );
  const changeFields = (next: ReportField[], bindings = draft.bindings) =>
    update({
      ...draft,
      config: { fields: next },
      bindings,
    });
  const inputs = bindingInputsFor(definition, draft.config);
  const errorsFor = (storage: 'config' | 'binding', field: string) =>
    issues
      .filter((entry) => entry.storage === storage && entry.field === field)
      .map((entry) => entry.message);

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        Report fields
        <InfoTooltip label="Report fields">
          These values are saved on this computer and visible in execution results. Do not include
          passwords or access tokens. Saving again replaces this device's report. Use the same field
          names, types and order at every Save Report node.
        </InfoTooltip>
      </div>
      {!editable ? (
        <div className="space-y-2">
          <p role="alert" className="text-xs text-warning">
            The saved report configuration needs repair. Configure replacement fields, then Save.
            Discard keeps the saved data.
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => update({ ...draft, ...newSaveReportValues() })}
          >
            Configure report fields
          </Button>
        </div>
      ) : (
        <div className='text-sm'>
          {fields.map((field, index) => (
            <div
              key={field.inputKey}
              role="group"
              aria-label={`Report field ${index + 1}`}
              className="min-w-0 space-y-3 rounded-lg border border-border p-3"
            >
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem] gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1 text-xs">
                    <label htmlFor={`${id}-${field.inputKey}`}>Field name</label>
                    <InfoTooltip label={`Field ${index + 1} name`}>
                      Name shown as a report column. Keep names unique and identical at every Save
                      Report node. Renaming preserves the chosen value.
                    </InfoTooltip>
                  </div>
                  <input
                    id={`${id}-${field.inputKey}`}
                    aria-label={`Field ${index + 1} name`}
                    className={controlClass}
                    value={field.name}
                    onChange={(event) =>
                      changeFields(
                        fields.map((entry) =>
                          entry.inputKey === field.inputKey
                            ? { ...entry, name: event.target.value }
                            : entry,
                        ),
                      )
                    }
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-1 text-xs">
                    <label htmlFor={`${id}-${field.inputKey}-type`}>Type</label>
                    <InfoTooltip label={`Field ${index + 1} type`}>
                      Text keeps characters, Number keeps a numeric value, and Boolean keeps true or
                      false. The selected source must have the matching type.
                    </InfoTooltip>
                  </div>
                  <select
                    id={`${id}-${field.inputKey}-type`}
                    aria-label={`Field ${index + 1} type`}
                    className={controlClass}
                    value={field.type}
                    onChange={(event) => {
                      const type = event.target.value as ReportField['type'];
                      const binding = draft.bindings[field.inputKey];
                      const fresh =
                        field.name === '' && binding?.kind === 'LITERAL' && binding.value === '';
                      changeFields(
                        fields.map((entry) =>
                          entry.inputKey === field.inputKey ? { ...entry, type } : entry,
                        ),
                        fresh
                          ? {
                              ...draft.bindings,
                              [field.inputKey]: {
                                kind: 'LITERAL',
                                value: type === 'number' ? 0 : type === 'boolean' ? false : '',
                              },
                            }
                          : draft.bindings,
                      );
                    }}
                  >
                    {SAVE_REPORT_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {typeLabels[type]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {['name', 'type']
                .flatMap((key) => errorsFor('config', `fields.${index}.${key}`))
                .map((message) => (
                  <p key={message} className="text-[11px] text-destructive">
                    {message}
                  </p>
                ))}
              <BindingSourceField
                allowEmptyText
                id={`${id}-${field.inputKey}-value`}
                title="Value"
                description="Choose the value to retain for this device. Variables and required earlier node outputs can supply results computed during the run."
                input={inputs[field.inputKey]!}
                binding={draft.bindings[field.inputKey]}
                workflow={workflow}
                workflowInputSchema={inputSchema}
                consumerNodeId={draft.nodeId}
                catalog={catalog}
                errors={errorsFor('binding', field.inputKey)}
                onChange={(binding) => {
                  const bindings = { ...draft.bindings };
                  if (binding) bindings[field.inputKey] = binding;
                  else delete bindings[field.inputKey];
                  update({ ...draft, bindings });
                }}
                onCreateWorkflowInput={(created) =>
                  update(
                    {
                      ...draft,
                      bindings: {
                        ...draft.bindings,
                        [field.inputKey]: { kind: 'WORKFLOW_INPUT', inputName: created.name },
                      },
                    },
                    addWorkflowInputField(inputSchema, created),
                  )
                }
              />
              <div className="flex justify-end gap-2">
                {([-1, 1] as const).map((direction) => (
                  <Button
                    key={direction}
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Move field ${index + 1} ${direction < 0 ? 'up' : 'down'}`}
                    disabled={
                      disabled || index + direction < 0 || index + direction >= fields.length
                    }
                    onClick={() => {
                      const next = [...fields];
                      [next[index], next[index + direction]] = [
                        next[index + direction]!,
                        next[index]!,
                      ];
                      changeFields(next);
                      focusKey.current = field.inputKey;
                    }}
                  >
                    {direction < 0 ? '↑' : '↓'}
                  </Button>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove field ${index + 1}`}
                  onClick={() => {
                    const bindings = { ...draft.bindings };
                    delete bindings[field.inputKey];
                    changeFields(
                      fields.filter((entry) => entry.inputKey !== field.inputKey),
                      bindings,
                    );
                    focusKey.current =
                      fields[index + 1]?.inputKey ?? fields[index - 1]?.inputKey ?? '';
                  }}
                >
                  Remove
                </Button>
              </div>
            </div>
          ))}
          <Button
            id={`${id}-add`}
            size="sm"
            variant="secondary"
            disabled={disabled || fields.length >= WORKFLOW_INPUT_MAX_FIELDS}
            onClick={() => {
              const inputKey = nextReportInputKey(fields);
              changeFields([...fields, { name: '', type: 'string', inputKey }], {
                ...draft.bindings,
                [inputKey]: { kind: 'LITERAL', value: '' },
              });
              focusKey.current = inputKey;
            }}
          >
            Add field
          </Button>
        </div>
      )}
      {reportColumnMismatches(
        workflow.nodes.map((node) =>
          node.id === draft.nodeId ? { ...node, config: draft.config } : node,
        ),
      ).length > 0 && (
        <p role="alert" className="text-[11px] text-warning">
          {SAVE_REPORT_COLUMNS_MESSAGE}
        </p>
      )}
      {errorsFor('config', 'fields').map((message) => (
        <p key={message} role="alert" className="text-[11px] text-destructive">
          {message}
        </p>
      ))}
    </fieldset>
  );
}
