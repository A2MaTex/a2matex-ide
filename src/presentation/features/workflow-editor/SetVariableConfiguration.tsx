import { useEffect, useId, useRef } from 'react';
import type { WorkflowDocument, WorkflowBinding } from '@domain/project/project';
import type { JsonValue } from '@shared/types/json-value';
import type { NodeDefinition } from '@domain/workflow/node-definition';
import { bindingInputsFor, inputSchemaFor } from '@domain/workflow/node-definition';
import type {
  NodeConfigurationDraft,
  NodeConfigurationIssue,
} from '@domain/workflow/node-configuration-draft';
import { addWorkflowInputField } from '@domain/workflow/workflow-inputs';
import {
  variableConfigShape,
  variableInputKeys,
  newSetVariableValues,
  addVariableRow,
  editVariableRow,
  type VariableValues,
  type VariableOperation,
} from '@domain/workflow/set-variable';
import {
  SET_VARIABLE_OPERATIONS,
  SET_VARIABLE_OPERATORS,
  SET_VARIABLE_SCALAR_TYPES,
  VARIABLE_OPERATION_LABELS,
  VARIABLE_OPERATOR_LABELS,
  VARIABLE_OPERATOR_SYMBOLS,
  VARIABLE_TYPE_LABELS,
} from '@domain/workflow/set-variable.constants';
import { WORKFLOW_INPUT_MAX_FIELDS } from '@domain/workflow/call-api.constants';
import { InfoTooltip } from '@presentation/components/ui/info-tooltip';
import { Button } from '@presentation/components/ui/button';
import { BindingSourceField } from './BindingSourceField';

const controlClass =
  'h-9 w-full min-w-0 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary';

export function SetVariableConfiguration({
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
  const buffers = useRef(new Map<VariableOperation, VariableValues>());
  const focusKey = useRef<string | null>(null);
  useEffect(() => {
    if (focusKey.current !== null) {
      document
        .getElementById(`${id}-${focusKey.current}${focusKey.current === 'add' ? '' : '-literal'}`)
        ?.focus();
      focusKey.current = null;
    }
  }, [draft.config, id]);
  const parsed = variableConfigShape.safeParse(draft.config);
  const config = parsed.success ? parsed.data : undefined;
  const operation = config?.operation ?? 'ASSIGN';
  const inputs = bindingInputsFor(definition, draft.config);
  const update = (next: NodeConfigurationDraft, schema = inputSchema) =>
    onChange(
      {
        ...next,
        inputSchema: inputSchemaFor(definition, next.config)!,
        bindingInputs: bindingInputsFor(definition, next.config),
      },
      schema,
    );
  const changeValues = (values: VariableValues) => update({ ...draft, ...values });
  const errorsFor = (storage: 'config' | 'binding', field: string) =>
    issues
      .filter((issue) => issue.storage === storage && issue.field === field)
      .map((issue) => issue.message);
  const label = (title: string, htmlFor: string, guide: string) => (
    <div className="mb-1 flex items-center gap-1 text-xs">
      <label htmlFor={htmlFor}>{title}</label>
      <InfoTooltip label={title}>{guide}</InfoTooltip>
    </div>
  );
  const changeOperation = (next: VariableOperation) => {
    if (!config || next === operation) return;
    buffers.current.set(
      operation,
      structuredClone({ config: draft.config, bindings: draft.bindings }),
    );
    if (operation === 'ASSIGN' || operation === 'CONVERT') {
      const other = operation === 'ASSIGN' ? 'CONVERT' : 'ASSIGN';
      const shared = buffers.current.get(other) ?? newSetVariableValues(other);
      buffers.current.set(other, {
        ...shared,
        bindings: draft.bindings.value ? { value: structuredClone(draft.bindings.value) } : {},
      });
    }
    const cached = structuredClone(buffers.current.get(next) ?? newSetVariableValues(next));
    cached.config = { ...cached.config, name: config.name, scope: config.scope, operation: next };
    changeValues(cached);
  };
  const display = (binding: WorkflowBinding | undefined): string => {
    if (!binding) return '[select value]';
    if (binding.kind === 'LITERAL') return JSON.stringify(binding.value) ?? '[enter value]';
    if (binding.kind === 'FLOW_VARIABLE') return `Flow.${binding.name}`;
    if (binding.kind === 'GLOBAL_VARIABLE') return `Run-group.${binding.name}`;
    if (binding.kind === 'WORKFLOW_INPUT') return String(binding.inputName || '[select input]');
    const producer = workflow.nodes.find((node) => node.id === binding.nodeId);
    const name =
      producer?.editor.name ||
      catalog.find((node) => node.type === producer?.type)?.displayName ||
      'Node';
    return `${name}.${binding.field || '[select output]'}`;
  };
  const field = (key: string, title: string) =>
    inputs[key] && (
      <BindingSourceField
        key={key}
        allowEmptyText
        id={`${id}-${key}`}
        title={title}
        description={
          operation === 'CALCULATE'
            ? 'Choose a number. Convert numeric text with a preceding Convert type node. A variable is checked when the node runs.'
            : 'Choose text, a number or a boolean from any normal source. Empty text, zero and false are valid values.'
        }
        input={inputs[key]!}
        binding={draft.bindings[key]}
        workflow={workflow}
        workflowInputSchema={inputSchema}
        consumerNodeId={draft.nodeId}
        catalog={catalog}
        errors={errorsFor('binding', key)}
        onChange={(binding) => {
          const bindings = { ...draft.bindings };
          if (binding) bindings[key] = binding;
          else delete bindings[key];
          update({ ...draft, bindings });
        }}
        onCreateWorkflowInput={(created) =>
          update(
            {
              ...draft,
              bindings: {
                ...draft.bindings,
                [key]: { kind: 'WORKFLOW_INPUT', inputName: created.name },
              },
            },
            addWorkflowInputField(inputSchema, created),
          )
        }
      />
    );
  const rows =
    config?.operation === 'CALCULATE'
      ? config.steps
      : config?.operation === 'BUILD_TEXT'
        ? config.parts
        : [];
  const preview =
    config?.operation === 'CALCULATE'
      ? config.steps.reduce(
          (expression, step) =>
            `(${expression} ${VARIABLE_OPERATOR_SYMBOLS[step.operator]} ${display(draft.bindings[step.inputKey])})`,
          display(draft.bindings[config.initialInputKey]),
        )
      : config?.operation === 'BUILD_TEXT'
        ? config.parts.map((part) => display(draft.bindings[part.inputKey])).join(' + ')
        : '';
  const repair = !config || issues.some((issue) => issue.code === 'unknown');
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 pb-4">
      <div className="grid grid-cols-[minmax(0,1fr)_7rem] items-start gap-3">
        <div className="min-w-0">
          {label(
            'Name',
            `${id}-name`,
            'Destination variable name. Saving the node edits the workflow; the value changes only when the node executes successfully.',
          )}
          <input
            id={`${id}-name`}
            className={controlClass}
            value={typeof draft.config.name === 'string' ? draft.config.name : ''}
            onChange={(event) =>
              update({ ...draft, config: { ...draft.config, name: event.target.value } })
            }
          />
          {errorsFor('config', 'name').map((message) => (
            <p key={message} className="text-[11px] text-destructive">
              {message}
            </p>
          ))}
        </div>
        <div className="min-w-0">
          {label(
            'Scope',
            `${id}-scope`,
            'Flow is private to this device execution. Run-group is shared by devices in this run. Values remain in RAM and are lost when the run ends or Runtime exits. Initialize a variable before reading it.',
          )}
          <select
            id={`${id}-scope`}
            className={controlClass}
            value={typeof draft.config.scope === 'string' ? draft.config.scope : ''}
            onChange={(event) =>
              update({ ...draft, config: { ...draft.config, scope: event.target.value } })
            }
          >
            <option value="" disabled>
              Select scope
            </option>
            <option value="FLOW">Flow</option>
            <option value="RUN_GROUP">Run-group</option>
          </select>
        </div>
      </div>
      {repair && (
        <div className="space-y-2">
          <p role="alert" className="text-xs text-warning">
            The saved operation needs repair. Configure a replacement, then Save. Discard keeps the
            saved data.
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              buffers.current.clear();
              const next = newSetVariableValues();
              next.config.name = typeof draft.config.name === 'string' ? draft.config.name : '';
              next.config.scope = draft.config.scope === 'RUN_GROUP' ? 'RUN_GROUP' : 'FLOW';
              changeValues(next);
            }}
          >
            Configure operation
          </Button>
        </div>
      )}
      {config && (
        <>
          <div>
            {label(
              'Operation',
              `${id}-operation`,
              'Assign stores one value. Convert changes its scalar type. Calculate applies ordered arithmetic. Build text joins ordered parts. Failure preserves the previous variable value.',
            )}
            <select
              id={`${id}-operation`}
              className={controlClass}
              value={operation}
              onChange={(event) => changeOperation(event.target.value as VariableOperation)}
            >
              {SET_VARIABLE_OPERATIONS.map((value) => (
                <option key={value} value={value}>
                  {VARIABLE_OPERATION_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
          {(operation === 'ASSIGN' || operation === 'CONVERT') &&
            field('value', operation === 'CONVERT' ? 'Value to convert' : 'Value')}
          {config.operation === 'CONVERT' && (
            <div>
              {label(
                'Convert to',
                `${id}-target`,
                'Text formats a scalar. Number requires complete numeric text using a decimal point, with no currency or grouping. Boolean accepts true or false text, ignoring case. Unsupported conversion fails the node.',
              )}
              <select
                id={`${id}-target`}
                className={controlClass}
                value={config.targetType}
                onChange={(event) =>
                  update({ ...draft, config: { ...draft.config, targetType: event.target.value } })
                }
              >
                {SET_VARIABLE_SCALAR_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {VARIABLE_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>
          )}
          {config.operation === 'CALCULATE' && field(config.initialInputKey, 'Start with')}
          {rows.map((row, index) => (
            <div
              key={row.inputKey}
              role="group"
              aria-label={`${operation === 'CALCULATE' ? 'Calculation step' : 'Text part'} ${index + 1}`}
              className="min-w-0 space-y-3 rounded-lg border border-border p-3"
            >
              <div className="flex items-center justify-between gap-1 text-xs font-semibold">
                <span>
                  {operation === 'CALCULATE' ? 'Step' : 'Part'} {index + 1}
                </span>
                <div className="flex gap-1">
                  {([-1, 1, 0] as const).map((direction) => (
                    <Button
                      key={direction}
                      size="sm"
                      variant="ghost"
                      aria-label={`${direction === 0 ? 'Remove' : 'Move'} ${operation === 'CALCULATE' ? 'step' : 'part'} ${index + 1}${direction === 0 ? '' : direction < 0 ? ' up' : ' down'}`}
                      disabled={
                        disabled ||
                        (direction === 0
                          ? rows.length === 1
                          : index + direction < 0 || index + direction >= rows.length)
                      }
                      onClick={() => {
                        const next = editVariableRow(draft, index, direction);
                        focusKey.current =
                          direction === 0
                            ? (rows[index + 1]?.inputKey ?? rows[index - 1]?.inputKey ?? 'add')
                            : row.inputKey;
                        changeValues(next);
                      }}
                    >
                      {direction === 0 ? 'Remove' : direction < 0 ? '↑' : '↓'}
                    </Button>
                  ))}
                </div>
              </div>
              {config.operation === 'CALCULATE' && (
                <div>
                  {label(
                    `Step ${index + 1} operator`,
                    `${id}-${row.inputKey}-operator`,
                    'Apply this operator to the running result and this value, from top to bottom. Moving a step moves its operator and source together. Divide and Remainder require a nonzero divisor; Remainder uses the dividend’s sign.',
                  )}
                  <select
                    id={`${id}-${row.inputKey}-operator`}
                    className={controlClass}
                    value={config.steps[index]!.operator}
                    onChange={(event) =>
                      update({
                        ...draft,
                        config: {
                          ...config,
                          steps: config.steps.map((step, at) =>
                            at === index ? { ...step, operator: event.target.value } : step,
                          ),
                        },
                      })
                    }
                  >
                    {SET_VARIABLE_OPERATORS.map((operator) => (
                      <option key={operator} value={operator}>
                        {VARIABLE_OPERATOR_LABELS[operator]}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {field(
                row.inputKey,
                operation === 'CALCULATE' ? `Step ${index + 1} value` : `Part ${index + 1} value`,
              )}
            </div>
          ))}
          {(config.operation === 'CALCULATE' || config.operation === 'BUILD_TEXT') && (
            <>
              <div className="flex items-center gap-1">
                <Button
                  id={`${id}-add`}
                  size="sm"
                  variant="secondary"
                  disabled={
                    disabled || variableInputKeys(config).length >= WORKFLOW_INPUT_MAX_FIELDS
                  }
                  onClick={() => {
                    const next = addVariableRow(draft);
                    const parsed = variableConfigShape.parse(next.config);
                    focusKey.current = variableInputKeys(parsed).at(-1)!;
                    changeValues(next);
                  }}
                >
                  {operation === 'CALCULATE' ? 'Add value' : 'Add part'}
                </Button>
                <InfoTooltip label="Value limit">{`Use up to ${WORKFLOW_INPUT_MAX_FIELDS} values, including Start with for Calculate. Runtime checks the total resolved input and result size.`}</InfoTooltip>
              </div>
              <div className="flex items-start gap-1 rounded-md bg-muted/40 p-2 text-xs">
                <span className="min-w-0 break-words" aria-label="Operation order">
                  {preview}
                </span>
                <InfoTooltip label="Operation order">
                  {operation === 'CALCULATE'
                    ? 'Symbolic preview only. Each step applies to the preceding result, with no automatic multiplication precedence. Runtime supplies live values.'
                    : 'Parts join exactly in this order. Include spaces and punctuation in literal text. Numbers and booleans become text. This does not print a Run message.'}
                </InfoTooltip>
              </div>
            </>
          )}
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
            Result:{' '}
            {config.operation === 'CALCULATE'
              ? 'Number'
              : config.operation === 'BUILD_TEXT'
                ? 'Text'
                : config.operation === 'CONVERT'
                  ? VARIABLE_TYPE_LABELS[config.targetType]
                  : 'Depends on source'}
            <InfoTooltip label="Stored result">
              Read the saved value using the matching variable source in later nodes. Set Variable
              has no bindable node output. Save Report is the explicit way to retain selected values
              after execution.
            </InfoTooltip>
          </div>
        </>
      )}
      {issues
        .filter((issue) => issue.storage === 'config' && issue.field !== 'name')
        .map((issue) => (
          <p
            key={issue.field + issue.message}
            role="alert"
            className="text-[11px] text-destructive"
          >
            {issue.message}
          </p>
        ))}
    </fieldset>
  );
}
