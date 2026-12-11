import { useId } from 'react';
import {
  FIND_INPUT_FIELDS,
  FIND_SEARCH_DEFAULTS,
  initializeFindConfig,
  newFindConfig,
} from '@domain/android-inspector/find-item-config';
import type {
  NodeConfigurationDraft,
  NodeConfigurationIssue,
} from '@domain/workflow/node-configuration-draft';
import {
  bindingInputsFor,
  inputSchemaFor,
  type NodeDefinition,
} from '@domain/workflow/node-definition';
import type { WorkflowBinding, WorkflowDocument } from '@domain/project/project';
import { addWorkflowInputField } from '@domain/workflow/workflow-inputs';
import type { JsonValue } from '@shared/types/json-value';
import { SelectorTargetCard } from '@presentation/features/android-inspector/CoordinatePicker';
import { InfoTooltip } from '@presentation/components/ui/info-tooltip';
import { Button } from '@presentation/components/ui/button';
import { BindingSourceField } from './BindingSourceField';

const controlClass =
  'h-9 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary';
const searchFields = {
  direction: {
    label: 'Direction',
    unit: '',
    help: 'Direction to seek new content inside the container. Down moves the finger upward.',
  },
  maxScrolls: {
    label: 'Maximum scrolls',
    unit: '',
    help: '0 checks the current view only. Each scroll allows another capture. Starts from the current list position; items can repeat or be skipped.',
  },
  searchTimeoutMs: {
    label: 'Search timeout',
    unit: 'ms',
    help: 'Total search budget including captures, swipes and waiting. The node timeout can end it sooner. Cancel interrupts the search.',
  },
  distancePercent: {
    label: 'Distance',
    unit: '%',
    help: '1–100% of the usable container area, after Runtime safety insets. This is not the whole screen.',
  },
  durationMs: {
    label: 'Swipe duration',
    unit: 'ms',
    help: 'Duration of each swipe, between 1 and 60000 ms.',
  },
  settleMs: {
    label: 'Delay after scroll',
    unit: 'ms',
    help: 'Wait before capturing the new view. 0 skips this wait. Delay after success is separate.',
  },
} satisfies Record<
  keyof typeof FIND_SEARCH_DEFAULTS,
  { label: string; unit: string; help: string }
>;
function numericValue(text: string): JsonValue {
  return /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : text;
}

export function FindItemConfiguration({
  draft,
  definition,
  workflow,
  catalog,
  inputSchema,
  revision,
  disabled,
  issues,
  onChange,
}: {
  draft: NodeConfigurationDraft;
  definition: NodeDefinition;
  workflow: WorkflowDocument;
  catalog: readonly NodeDefinition[];
  inputSchema: JsonValue;
  revision: number;
  disabled: boolean;
  issues: readonly NodeConfigurationIssue[];
  onChange(draft: NodeConfigurationDraft, schema: JsonValue): void;
}) {
  const id = useId();
  if (!definition.findItem)
    return (
      <p role="alert" className="text-xs text-destructive">
        Find Item catalog configuration is unsupported. Refresh the node catalog or update Studio.
        Existing data is preserved.
      </p>
    );
  const oldShape =
    Object.keys(draft.config).some((key) => key !== 'match' && key !== 'search') ||
    Object.keys(draft.bindings).some(
      (key) => !(FIND_INPUT_FIELDS as readonly string[]).includes(key),
    );
  if (oldShape)
    return (
      <div className="space-y-2">
        <p role="alert" className="text-xs text-warning">
          This node uses the previous selector design. Reconfigure it explicitly, then Save. Discard
          keeps the saved data.
        </p>
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          onClick={() => {
            const config = newFindConfig();
            onChange(
              {
                ...draft,
                config,
                bindings: {},
                bindingInputs: bindingInputsFor(definition, config),
                inputSchema: inputSchemaFor(definition, config)!,
              },
              inputSchema,
            );
          }}
        >
          Reconfigure Find Item
        </Button>
      </div>
    );
  const search =
    draft.config.search &&
    typeof draft.config.search === 'object' &&
    !Array.isArray(draft.config.search)
      ? draft.config.search
      : {};
  const incomplete =
    !Object.hasOwn(draft.config, 'match') ||
    !Object.hasOwn(draft.config, 'search') ||
    Object.keys(FIND_SEARCH_DEFAULTS).some((key) => !Object.hasOwn(search, key));
  const errors = (field: string, storage: NodeConfigurationIssue['storage']) =>
    issues
      .filter((issue) => issue.field === field && issue.storage === storage)
      .map((issue) => issue.message);
  const showErrors = (field: string) =>
    errors(field, 'config').map((message, i) => (
      <p key={i} className="text-xs text-destructive">
        {message}
      </p>
    ));
  const changeBinding = (key: string, binding: WorkflowBinding | undefined) => {
    const bindings = { ...draft.bindings };
    if (binding) bindings[key] = binding;
    else delete bindings[key];
    onChange({ ...draft, bindings }, inputSchema);
  };
  const bindings = bindingInputsFor(definition, draft.config);
  return (
    <fieldset disabled={disabled} className="space-y-4" aria-label="Find Item configuration">
      {incomplete && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            onChange({ ...draft, config: initializeFindConfig(draft.config) }, inputSchema)
          }
        >
          Initialize missing settings
        </Button>
      )}
      <SelectorTargetCard
        key={`${draft.nodeId}:${revision}`}
        nodeLabel={definition.displayName}
        spec={{ field: 'containerResourceId', container: true }}
        bindings={draft.bindings}
        bindingInputs={bindings}
        onApply={(value) => {
          if (!disabled) changeBinding('containerResourceId', { kind: 'LITERAL', value });
        }}
      />
      <BindingSourceField
        id={`${id}-container`}
        input={bindings.containerResourceId}
        binding={draft.bindings.containerResourceId}
        title="Container resource ID"
        description="Pick the list or enter its resource ID exactly. Both qualified and unqualified IDs are supported. The container must be uniquely visible."
        workflow={workflow}
        catalog={catalog}
        workflowInputSchema={inputSchema}
        consumerNodeId={draft.nodeId}
        errors={errors('containerResourceId', 'binding')}
        onChange={(binding) => changeBinding('containerResourceId', binding)}
        onCreateWorkflowInput={(input) =>
          onChange(
            {
              ...draft,
              bindings: {
                ...draft.bindings,
                containerResourceId: { kind: 'WORKFLOW_INPUT', inputName: input.name },
              },
            },
            addWorkflowInputField(inputSchema, input),
          )
        }
      />
      <div className="space-y-1">
        <div className="flex items-center gap-1">
          <label htmlFor={`${id}-match`} className="text-xs font-medium">
            Match
          </label>
          <InfoTooltip label="Match">
            Compare the keyword with text or content description on each visible descendant.
            Matching is case-sensitive and preserves accents and spaces. The first matching element
            is returned; a matching child takes precedence over its matching parent.
          </InfoTooltip>
        </div>
        <select
          id={`${id}-match`}
          className={controlClass}
          value={typeof draft.config.match === 'string' ? draft.config.match : ''}
          onChange={(event) =>
            onChange(
              { ...draft, config: { ...draft.config, match: event.target.value } },
              inputSchema,
            )
          }
        >
          <option value="" disabled>
            Select match
          </option>
          <option value="CONTAINS">Contains</option>
          <option value="EQ">Equals</option>
        </select>
        {showErrors('match')}
      </div>
      <BindingSourceField
        id={`${id}-keyword`}
        input={bindings.keyword}
        binding={draft.bindings.keyword}
        title="Keyword"
        description="Text to find. Runtime checks text and content description automatically. Enter a nonempty value; no trimming or case conversion is applied."
        workflow={workflow}
        catalog={catalog}
        workflowInputSchema={inputSchema}
        consumerNodeId={draft.nodeId}
        errors={errors('keyword', 'binding')}
        onChange={(binding) => changeBinding('keyword', binding)}
        onCreateWorkflowInput={(input) =>
          onChange(
            {
              ...draft,
              bindings: {
                ...draft.bindings,
                keyword: { kind: 'WORKFLOW_INPUT', inputName: input.name },
              },
            },
            addWorkflowInputField(inputSchema, input),
          )
        }
      />
      <details
        open={
          issues.some((issue) => issue.storage === 'config' && issue.field.startsWith('search')) ||
          undefined
        }
      >
        <summary className="cursor-pointer text-xs font-medium">Advanced search</summary>
        <div className="mt-3 space-y-3">
          {showErrors('search')}
          {(Object.keys(searchFields) as (keyof typeof searchFields)[]).map((key) => {
            const field = searchFields[key];
            const value = search[key];
            const change = (value: JsonValue) =>
              onChange(
                { ...draft, config: { ...draft.config, search: { ...search, [key]: value } } },
                inputSchema,
              );
            return (
              <div key={key} className="space-y-1">
                <div className="flex items-center gap-1">
                  <label className="text-xs font-medium" htmlFor={`${id}-${key}`}>
                    {field.label}
                  </label>
                  <InfoTooltip label={field.label}>{field.help}</InfoTooltip>
                </div>
                <div className="flex items-center gap-2">
                  {key === 'direction' ? (
                    <select
                      id={`${id}-${key}`}
                      className={controlClass}
                      value={typeof value === 'string' ? value : ''}
                      onChange={(event) => change(event.target.value)}
                    >
                      <option value="" disabled>
                        Select direction
                      </option>
                      {['DOWN', 'UP', 'LEFT', 'RIGHT'].map((direction) => (
                        <option key={direction} value={direction}>
                          {direction[0] + direction.slice(1).toLowerCase()}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={`${id}-${key}`}
                      className={controlClass}
                      inputMode="numeric"
                      value={typeof value === 'number' || typeof value === 'string' ? value : ''}
                      aria-invalid={errors(`search.${key}`, 'config').length > 0}
                      onChange={(event) => change(numericValue(event.target.value))}
                    />
                  )}
                  <span className="text-xs text-muted-foreground">{field.unit}</span>
                </div>
                {showErrors(`search.${key}`)}
              </div>
            );
          })}
        </div>
      </details>
      <section className="space-y-2" aria-label="Find Item outputs">
        <div className="flex items-center gap-1 text-xs font-medium">
          Outputs
          <InfoTooltip label="Find Item outputs">
            Find Item does not tap. Connect success to Tap or Long Press, choose Absolute Pixels and
            bind X to this node's x output and Y to its y output. Text and contentDescription are
            raw values and may be empty. Re-find after the screen moves; coordinates are not a
            durable element handle.
          </InfoTooltip>
        </div>
        <table className="w-full text-left text-[11px]" aria-label="Find Item output fields">
          <thead className="sr-only">
            <tr>
              <th>Outputs</th>
              <th>Meaning</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            <tr>
              <th scope="row" className="py-2 pr-3 font-normal">
                <code>x</code>, <code>y</code>
              </th>
              <td className="py-2 text-muted-foreground">
                Center point · integer pixels for Tap / Long Press
              </td>
            </tr>
            <tr>
              <th scope="row" className="py-2 pr-3 font-normal">
                <code>left</code>, <code>top</code>, <code>right</code>, <code>bottom</code>
              </th>
              <td className="py-2 text-muted-foreground">Visible bounds · integer pixels</td>
            </tr>
            <tr>
              <th scope="row" className="py-2 pr-3 font-normal">
                <code>text</code>
              </th>
              <td className="py-2 text-muted-foreground">Element text · string, may be empty</td>
            </tr>
            <tr>
              <th scope="row" className="py-2 pr-3 font-normal">
                <code>contentDescription</code>
              </th>
              <td className="py-2 text-muted-foreground">
                Accessibility description · string, may be empty
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </fieldset>
  );
}
