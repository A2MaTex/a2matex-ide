import { SetVariableConfiguration } from './SetVariableConfiguration';
import { SaveReportConfiguration } from './SaveReportConfiguration';
import { CallApiConfiguration } from './CallApiConfiguration';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CircleAlert,
  Copy,
  CopyPlus,
  GitBranch,
  HelpCircle,
  Plus,
  Save,
  Settings2,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  MAX_NODE_POST_DELAY_MS,
  MAX_NODE_MESSAGE_UTF8_BYTES,
  type WorkflowDocument,
  type WorkflowNode,
} from '@domain/project/project';
import {
  configurationCommitPayload,
  createNodeConfigurationDraft,
  selectDraftTargetMode,
  setDraftBinding,
  setDraftBindingValue,
  setDraftConfigValue,
  validateNodeConfigurationDraft,
  type NodeConfigurationDraft,
} from '@domain/workflow/node-configuration-draft';
import {
  coordinateTargetSpec,
  packageTargetSpec,
  selectorTargetSpec,
} from '@domain/android-inspector/coordinate-targets';
import { switchRules, type NodeDefinition } from '@domain/workflow/node-definition';
import { defaultBindingFor, preferredBindingKind } from '@domain/workflow/workflow-binding';
import { addWorkflowInputField, type WorkflowInputField } from '@domain/workflow/workflow-inputs';
import type { WorkflowCommand } from '@domain/workflow/workflow-commands';
import { validateBindingReferences, type WorkflowIssue } from '@domain/workflow/workflow-validator';
import type { JsonValue } from '@shared/types/json-value';
import { FIND_ITEM_TYPE } from '@domain/android-inspector/find-item-config';
import { FindItemConfiguration } from './FindItemConfiguration';
import { nodeMessageBytes } from '@domain/workflow/node-messages';
import { Button } from '@presentation/components/ui/button';
import { InfoTooltip } from '@presentation/components/ui/info-tooltip';
import { SWITCH_OPERATOR_GUIDES } from '@presentation/features/workflow-editor/inspector-guidance';
import { toast } from '@presentation/components/ui/toast-store';
import { LegacyPropertyField } from '@presentation/features/workflow-editor/LegacyPropertyField';
import { BindingSourceField } from '@presentation/features/workflow-editor/BindingSourceField';
import {
  CoordinateTargetCard,
  PackageTargetCard,
  SelectorTargetCard,
} from '@presentation/features/android-inspector/CoordinatePicker';
import { NodeIcon } from '@presentation/features/workflow-editor/node-icons';
import { SchemaValueField } from '@presentation/features/workflow-editor/SchemaValueField';
import { switchOperatorLabel } from '@presentation/features/workflow-editor/switch-presentation';
import { useEditorStore } from '@presentation/stores/editor-store';

interface NodeConfigurationInspectorProps {
  catalog: readonly NodeDefinition[];
  workflow: WorkflowDocument;
  workflowInputSchema: JsonValue;
  node: WorkflowNode | null;
  revision: number;
  issues: readonly WorkflowIssue[];
  execute(command: WorkflowCommand, inputSchema?: JsonValue): boolean;
  onDirtyChange(nodeId: string | null): void;
  onDuplicate(): void;
  onDelete(): void;
  onClose(): void;
}

function InspectorHeader({ onClose }: { onClose(): void }) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/80 bg-panel/95 px-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground backdrop-blur">
      <Settings2 className="size-3.5" />
      <span className="flex-1">Configure node</span>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close node configuration"
        className="grid size-6 place-items-center transition-colors hover:text-foreground"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}

function InspectorSection({
  title,
  description,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  badge?: string | number;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-border pt-4 first:border-t-0">
      <div className="mb-3 flex items-center gap-1">
        <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
        {description ? <InfoTooltip label={title}>{description}</InfoTooltip> : null}
      </div>
      <div className="space-y-4 pb-4">{children}</div>
    </section>
  );
}

function ConfiguredInspector(props: {
  definition: NodeDefinition;
  catalog: readonly NodeDefinition[];
  workflow: WorkflowDocument;
  workflowInputSchema: JsonValue;
  node: WorkflowNode;
  revision: number;
  issues: readonly WorkflowIssue[];
  execute(command: WorkflowCommand, inputSchema?: JsonValue): boolean;
  onDirtyChange(nodeId: string | null): void;
  onDuplicate(): void;
  onDelete(): void;
  onClose(): void;
}) {
  const {
    definition,
    catalog,
    workflow,
    workflowInputSchema,
    node,
    revision,
    issues: committedIssues,
    execute,
    onDirtyChange,
    onDuplicate,
    onDelete,
    onClose,
  } = props;
  const openHelp = useEditorStore((state) => state.openHelp);
  const committedDraft = useMemo(
    () => createNodeConfigurationDraft(node, revision, definition),
    [definition, node, revision],
  );
  const [pendingDraft, setDraft] = useState(committedDraft);
  const [pendingWorkflowInputSchema, setPendingWorkflowInputSchema] = useState(workflowInputSchema);
  const [dirty, setDirty] = useState(false);
  const [variableSession, setVariableSession] = useState(0);
  const [draftDefinition, setDraftDefinition] = useState(definition);
  const [postDelayEdit, setPostDelayEdit] = useState<{ text: string; invalid: boolean } | null>(
    null,
  );
  const [waitEdit, setWaitEdit] = useState<{ text: string; invalid: boolean } | null>(null);
  const queryNode = node.type === 'android.read_text' || node.type === 'android.check_element';
  const waitSchema = definition.bindingInputs?.waitMs?.valueSchema;
  const waitBounds = waitSchema?.type === 'integer' ? waitSchema : undefined;
  const waitError = `Enter a whole number from ${waitBounds?.minimum} to ${waitBounds?.maximum} ms.`;
  const draft = dirty ? pendingDraft : committedDraft;
  const draftWorkflowInputSchema = dirty ? pendingWorkflowInputSchema : workflowInputSchema;
  const draftIssues = useMemo(() => {
    const result = validateNodeConfigurationDraft(draft, definition);
    if (
      definition.targeting ||
      definition.type === FIND_ITEM_TYPE ||
      definition.callApi ||
      definition.saveReport ||
      definition.setVariable
    ) {
      const prospectiveNode = { ...node, config: draft.config, bindings: draft.bindings };
      const prospectiveWorkflow = {
        ...workflow,
        nodes: workflow.nodes.map((entry) => (entry.id === node.id ? prospectiveNode : entry)),
      };
      for (const issue of validateBindingReferences(
        prospectiveWorkflow,
        prospectiveNode,
        definition,
        catalog,
        draftWorkflowInputSchema,
      )) {
        const field = issue.propertyPath?.slice('bindings.'.length);
        if (
          field &&
          !result.some((entry) => entry.storage === 'binding' && entry.field === field)
        ) {
          result.push({ field, storage: 'binding', code: 'invalid', message: issue.message });
        }
      }
    }
    if (dirty && postDelayEdit?.invalid) {
      result.push({
        field: 'postDelayMs',
        storage: 'execution',
        code: 'invalid',
        message: `Enter a whole number from 0 to ${MAX_NODE_POST_DELAY_MS} ms.`,
      });
    }
    if (dirty && waitEdit?.invalid) {
      result.push({ field: 'waitMs', storage: 'binding', code: 'invalid', message: waitError });
    }
    return result;
  }, [
    definition,
    draft,
    dirty,
    postDelayEdit,
    waitEdit,
    waitError,
    node,
    workflow,
    catalog,
    draftWorkflowInputSchema,
  ]);
  const postDelayIssue = draftIssues.find(
    (issue) => issue.field === 'postDelayMs' && issue.storage === 'execution',
  );
  const stale =
    dirty &&
    (revision !== draft.baseRevision ||
      (Boolean(definition.setVariable || draftDefinition.setVariable) &&
        draftDefinition !== definition));
  const switchLiteralValue = draft.bindings.value?.value;
  const switchLiteralType =
    typeof switchLiteralValue === 'string'
      ? 'string'
      : typeof switchLiteralValue === 'number'
        ? 'number'
        : typeof switchLiteralValue === 'boolean'
          ? 'boolean'
          : undefined;
  const switchOperators =
    definition.switch?.operators.filter(
      (operator) => !switchLiteralType || operator.supportedTypes.includes(switchLiteralType),
    ) ?? [];

  useEffect(() => {
    onDirtyChange(dirty ? node.id : null);
    return () => onDirtyChange(null);
  }, [dirty, node.id, onDirtyChange]);

  const update = (next: NodeConfigurationDraft) => {
    setDraft(next);
    if (!dirty) setDraftDefinition(definition);
    setDirty(true);
  };
  const updateValue = (storage: 'binding' | 'config', name: string, value: JsonValue | undefined) =>
    update(
      storage === 'config'
        ? setDraftConfigValue(draft, name, value)
        : setDraftBindingValue(draft, name, value),
    );
  const updateSwitchRules = (
    rules: Array<{ id: string; operator: string }>,
    bindings = draft.bindings,
  ) =>
    update({
      ...setDraftConfigValue(draft, 'rules', rules),
      bindings: structuredClone(bindings),
    });
  const addSwitchRule = () => {
    const switchDefinition = definition.switch;
    const operator = switchOperators[0];
    if (!switchDefinition || !operator) return;
    const id = crypto.randomUUID();
    const rules = [...switchRules(draft.config), { id, operator: operator.value }];
    const bindings = { ...draft.bindings };
    if (operator.operandCount === 1) {
      const kind = preferredBindingKind(switchDefinition.operand);
      if (kind) bindings[id] = defaultBindingFor(switchDefinition.operand, kind);
    }
    updateSwitchRules(rules, bindings);
  };
  const changeSwitchOperator = (ruleId: string, operatorValue: string) => {
    if (!definition.switch) return;
    const operator = definition.switch.operators.find(({ value }) => value === operatorValue);
    if (!operator) return;
    const rules = switchRules(draft.config).map((rule) =>
      rule.id === ruleId ? { ...rule, operator: operatorValue } : rule,
    );
    const bindings = { ...draft.bindings };
    if (operator.operandCount === 0) delete bindings[ruleId];
    if (operator.operandCount === 1 && !bindings[ruleId]) {
      const kind = preferredBindingKind(definition.switch.operand);
      if (kind) bindings[ruleId] = defaultBindingFor(definition.switch.operand, kind);
    }
    updateSwitchRules(rules, bindings);
  };
  const deleteSwitchRule = (ruleId: string) => {
    const rules = switchRules(draft.config).filter(({ id }) => id !== ruleId);
    const bindings = { ...draft.bindings };
    delete bindings[ruleId];
    updateSwitchRules(rules, bindings);
  };
  const duplicateSwitchRule = (ruleId: string) => {
    const rules = switchRules(draft.config);
    const index = rules.findIndex(({ id }) => id === ruleId);
    if (index < 0) return;
    const id = crypto.randomUUID();
    const next = [...rules];
    next.splice(index + 1, 0, { ...rules[index]!, id });
    const bindings = { ...draft.bindings };
    if (bindings[ruleId]) bindings[id] = structuredClone(bindings[ruleId]);
    updateSwitchRules(next, bindings);
  };
  const moveSwitchRule = (index: number, direction: -1 | 1) => {
    const rules = [...switchRules(draft.config)];
    const target = index + direction;
    if (target < 0 || target >= rules.length) return;
    [rules[index], rules[target]] = [rules[target]!, rules[index]!];
    updateSwitchRules(rules);
  };
  const cancel = () => {
    setDraft(committedDraft);
    setPostDelayEdit(null);
    setWaitEdit(null);
    setPendingWorkflowInputSchema(workflowInputSchema);
    setDirty(false);
    setVariableSession((value) => value + 1);
    onDirtyChange(null);
  };
  const save = () => {
    if (!dirty || stale || draftIssues.length > 0) return;
    const schemaChanged =
      JSON.stringify(draftWorkflowInputSchema) !== JSON.stringify(workflowInputSchema);
    const applied = execute(
      {
        type: 'node.commitConfiguration',
        payload: configurationCommitPayload(draft, definition),
      },
      schemaChanged ? draftWorkflowInputSchema : undefined,
    );
    if (applied) {
      setPostDelayEdit(null);
      setWaitEdit(null);
      setDirty(false);
      setVariableSession((value) => value + 1);
      toast.success('Node configuration saved');
    } else {
      toast.error('Unable to save node configuration');
    }
  };

  const schemaIssues = (storage: 'binding' | 'config', field: string) =>
    draftIssues
      .filter((entry) => entry.storage === storage && entry.field === field)
      .map((entry) => entry.message);
  const nodeCommittedIssues = committedIssues.filter((entry) => entry.nodeId === node.id);
  const findNode = definition.type === FIND_ITEM_TYPE;
  const httpNode = Boolean(definition.callApi);
  const reportNode = Boolean(definition.saveReport);
  const variableNode = Boolean(definition.setVariable || (dirty && draftDefinition.setVariable));
  const configFields =
    !findNode && !httpNode && !reportNode && !variableNode && definition.configSchema
      ? Object.entries(definition.configSchema.properties).filter(
          ([name]) => !(definition.switch && name === 'rules'),
        )
      : [];
  const bindingFields =
    definition.switch || findNode || httpNode || reportNode || variableNode
      ? []
      : Object.entries(draft.bindingInputs);
  const switchValueInput = definition.switch ? draft.bindingInputs.value : undefined;
  const connectedTargetFor = (port: string) => {
    const edge = workflow.edges.find(
      (candidate) => candidate.sourceNodeId === node.id && candidate.sourcePort === port,
    );
    if (!edge) return null;
    const target = workflow.nodes.find((candidate) => candidate.id === edge.targetNodeId);
    if (!target) return 'Unknown node';
    const targetDefinition = catalog.find((candidate) => candidate.type === target.type);
    return target.editor.name?.trim() || targetDefinition?.displayName || target.type;
  };
  const nodeLabels = Object.fromEntries(
    workflow.nodes.map((entry) => [
      entry.id,
      entry.editor.name?.trim() ||
        catalog.find((candidate) => candidate.type === entry.type)?.displayName ||
        entry.id,
    ]),
  );
  const coordinateSpec = coordinateTargetSpec(draft.config.targetMode, draft.bindingInputs);
  const selectorSpec = selectorTargetSpec(
    draft.config.targetMode,
    draft.bindingInputs,
    definition.type,
  );
  const packageSpec = packageTargetSpec(definition.type, draft.bindingInputs);
  const hasErrorPolicy = definition.outputPortKeys?.includes('error') ?? false;

  return (
    <section className="flex h-full min-h-0 flex-col bg-panel" aria-label="Node configuration">
      <header className="flex shrink-0 items-center gap-2.5 border-b border-border px-4 py-3">
        <span
          data-category={definition.category.toLowerCase()}
          className="node-icon grid size-8 shrink-0 place-items-center rounded-lg"
        >
          <NodeIcon icon={definition.icon} className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h2 className="truncate text-[15px] font-semibold text-foreground">
              {node.editor.name?.trim() || definition.displayName}
            </h2>
            <InfoTooltip label={definition.displayName}>
              {definition.description || `Configure ${definition.displayName} for this workflow.`}
              {node.type === 'flow.wait_variable'
                ? '\nExecution support is deferred. Check Runtime compatibility before using this node.'
                : ''}
            </InfoTooltip>
            {nodeCommittedIssues.length > 0 ? (
              <span
                className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-destructive/10 px-1.5 py-0.5 text-[11px] font-medium text-destructive"
                title={`${nodeCommittedIssues.length} validation issue(s)`}
              >
                <CircleAlert className="size-3" /> {nodeCommittedIssues.length}
              </span>
            ) : null}
          </div>
          <div
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={definition.description}
          >
            {definition.type}
          </div>
        </div>
        <div className="flex shrink-0 items-center">
          <button
            type="button"
            onClick={() => openHelp({ type: definition.type, version: definition.version })}
            title="Help"
            aria-label="Help"
            className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <HelpCircle className="size-4" />
          </button>
          <button
            type="button"
            onClick={onDuplicate}
            disabled={node.type === 'flow.start'}
            title={node.type === 'flow.start' ? 'The Start node cannot be duplicated' : 'Duplicate'}
            aria-label="Duplicate node"
            className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <Copy className="size-4" />
          </button>
          <button
            type="button"
            onClick={onDelete}
            disabled={
              node.type === 'flow.start' &&
              workflow.nodes.filter((candidate) => candidate.type === 'flow.start').length === 1
            }
            title={
              node.type === 'flow.start' &&
              workflow.nodes.filter((candidate) => candidate.type === 'flow.start').length === 1
                ? 'Every workflow must keep one Start node'
                : 'Delete'
            }
            aria-label="Delete node"
            className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          >
            <Trash2 className="size-4" />
          </button>
          <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close node configuration"
            title="Close"
            className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
      </header>

      <div className="node-config-body min-h-0 flex-1 overflow-y-auto">
        <div className="space-y-1 px-4 pb-4 pt-3">
          {stale ? (
            <div className="flex gap-2 rounded-lg bg-destructive/10 p-3 text-[10px] leading-4 text-destructive">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              This node changed while the form was open. Discard this draft and reopen the panel.
            </div>
          ) : null}

          {!dirty && nodeCommittedIssues.length > 0 ? (
            <div className="flex gap-2 rounded-lg bg-warning/10 p-3 text-[10px] leading-4 text-warning">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              This node has {nodeCommittedIssues.length} validation issue
              {nodeCommittedIssues.length === 1 ? '' : 's'}. Fields requiring attention are marked
              below.
            </div>
          ) : null}

          {variableNode && (
            <SetVariableConfiguration
              key={variableSession}
              draft={draft}
              definition={stale ? draftDefinition : definition}
              workflow={workflow}
              catalog={catalog}
              inputSchema={draftWorkflowInputSchema}
              disabled={stale}
              issues={draftIssues}
              onChange={(next, schema) => {
                setPendingWorkflowInputSchema(schema);
                update(next);
              }}
            />
          )}
          {reportNode && (
            <SaveReportConfiguration
              draft={draft}
              definition={definition}
              workflow={workflow}
              catalog={catalog}
              inputSchema={draftWorkflowInputSchema}
              disabled={stale}
              issues={draftIssues}
              onChange={(next, schema) => {
                setPendingWorkflowInputSchema(schema);
                update(next);
              }}
            />
          )}
          {httpNode && (
            <CallApiConfiguration
              draft={draft}
              definition={definition}
              workflow={workflow}
              catalog={catalog}
              inputSchema={draftWorkflowInputSchema}
              nodeId={node.id}
              disabled={stale}
              issues={draftIssues}
              onChange={(next, schema) => {
                setPendingWorkflowInputSchema(schema);
                update(next);
              }}
            />
          )}
          {findNode && (
            <FindItemConfiguration
              draft={draft}
              definition={definition}
              workflow={workflow}
              catalog={catalog}
              inputSchema={draftWorkflowInputSchema}
              revision={revision}
              disabled={stale}
              issues={draftIssues}
              onChange={(next, schema) => {
                setPendingWorkflowInputSchema(schema);
                update(next);
              }}
            />
          )}
          {definition.configSchema && configFields.length > 0 ? (
            <InspectorSection
              icon={SlidersHorizontal}
              title={definition.targeting ? 'Target and configuration' : 'Configuration'}
              description={
                definition.targeting
                  ? 'Choose how this node locates and interacts with its target.'
                  : 'Static values that control how this node behaves.'
              }
              badge={configFields.length}
            >
              {configFields.map(([name, schema]) => (
                <SchemaValueField
                  key={`config-${name}`}
                  id={`property-${name}`}
                  name={name}
                  nodeType={node.type}
                  schema={schema}
                  value={draft.config[name]}
                  errors={schemaIssues('config', name)}
                  onChange={(value) => {
                    const next =
                      name === 'targetMode' && typeof value === 'string' && definition.targeting
                        ? selectDraftTargetMode(draft, definition, value)
                        : setDraftConfigValue(draft, name, value);
                    if (next !== draft) update(next);
                  }}
                />
              ))}
            </InspectorSection>
          ) : !definition.configSchema ? (
            <InspectorSection
              icon={SlidersHorizontal}
              title="Configuration"
              description="Node-specific configuration values."
            >
              {Object.entries(definition.properties.properties).map(([name, property]) => (
                <LegacyPropertyField
                  key={name}
                  draft={draft}
                  name={name}
                  property={property}
                  onChange={(value) => updateValue(property.storage, name, value)}
                />
              ))}
            </InspectorSection>
          ) : null}

          {definition.configSchema && bindingFields.length > 0 ? (
            <InspectorSection
              icon={Zap}
              title={definition.targeting || packageSpec ? 'Target values' : 'Inputs'}
              description="Choose where each value comes from. Required inputs must be complete before saving."
              badge={bindingFields.length}
            >
              {queryNode ? (
                <InfoTooltip label={`${definition.displayName} results`}>
                  {node.type === 'android.read_text'
                    ? 'Read exposed text from exactly one visible match. Empty text is valid; missing or ambiguous matches fail. No OCR or number conversion.'
                    : 'Return whether any visible element matches. Use exists in a Switch to choose found or missing; capture failures are errors.'}
                </InfoTooltip>
              ) : null}
              {coordinateSpec ? (
                <CoordinateTargetCard
                  nodeLabel={node.editor.name?.trim() || definition.displayName}
                  spec={coordinateSpec}
                  nodeLabels={nodeLabels}
                  bindings={draft.bindings}
                  bindingInputs={draft.bindingInputs}
                  onApply={(values) => {
                    let next = draft;
                    for (const slot of coordinateSpec.slots) {
                      const value = values[slot.key];
                      if (!value) continue;
                      next = setDraftBindingValue(next, slot.xField, value.x);
                      next = setDraftBindingValue(next, slot.yField, value.y);
                    }
                    update(next);
                  }}
                />
              ) : null}
              {selectorSpec ? (
                <SelectorTargetCard
                  nodeLabel={node.editor.name?.trim() || definition.displayName}
                  spec={selectorSpec}
                  bindings={draft.bindings}
                  bindingInputs={draft.bindingInputs}
                  onApply={(resourceId) =>
                    update(setDraftBindingValue(draft, selectorSpec.field, resourceId))
                  }
                />
              ) : null}
              {packageSpec ? (
                <PackageTargetCard
                  nodeLabel={node.editor.name?.trim() || definition.displayName}
                  spec={packageSpec}
                  bindings={draft.bindings}
                  bindingInputs={draft.bindingInputs}
                  onApply={(packageName) =>
                    update(setDraftBindingValue(draft, packageSpec.field, packageName))
                  }
                />
              ) : null}
              {bindingFields.map(([name, input]) => {
                const pair = coordinateSpec?.slots.find(
                  (slot) => slot.xField === name || slot.yField === name,
                );
                if (pair && pair.yField === name) return null;
                const field = (fieldName: string, fieldInput: typeof input) => (
                  <BindingSourceField
                    key={`binding-${fieldName}`}
                    id={`property-${fieldName}`}
                    input={fieldInput}
                    binding={draft.bindings[fieldName]}
                    workflow={workflow}
                    workflowInputSchema={draftWorkflowInputSchema}
                    consumerNodeId={node.id}
                    catalog={catalog}
                    errors={schemaIssues('binding', fieldName)}
                    title={queryNode && fieldName === 'selector_id' ? 'Resource ID' : undefined}
                    description={
                      queryNode && fieldName === 'selector_id'
                        ? 'Pick a resource ID from the device or enter it exactly, such as homeLazyColumn or com.example:id/submit. You can also choose another value source.'
                        : undefined
                    }
                    {...(node.type === 'android.check_element' && fieldName === 'waitMs'
                      ? {
                          title: 'Wait up to (ms)',
                          description:
                            '0 checks once. Positive waits check immediately, then pause two seconds after each completed absent capture. Capture time counts; very short waits may time out before a check completes. The advanced node timeout can end the search earlier. Pause applies at node boundaries; Cancel interrupts checking.',
                          showDefaultLiteral: true,
                          literalPlaceholder: '0 — check once',
                          numericEdit: {
                            text:
                              dirty && waitEdit
                                ? waitEdit.text
                                : draft.bindings.waitMs?.kind === 'LITERAL'
                                  ? String(draft.bindings.waitMs.value ?? '')
                                  : draft.bindings.waitMs === undefined
                                    ? String(waitSchema?.default ?? 0)
                                    : '',
                            onChange: (text: string) => {
                              const number = Number(text);
                              const invalid =
                                text !== '' &&
                                (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ||
                                  !Number.isSafeInteger(number) ||
                                  (waitBounds?.minimum !== undefined &&
                                    number < waitBounds.minimum) ||
                                  (waitBounds?.maximum !== undefined &&
                                    number > waitBounds.maximum));
                              setWaitEdit({ text, invalid });
                              update(
                                invalid
                                  ? draft
                                  : setDraftBindingValue(
                                      draft,
                                      fieldName,
                                      text === '' ? undefined : number,
                                    ),
                              );
                            },
                          },
                        }
                      : {})}
                    onChange={(binding) => {
                      if (fieldName === 'waitMs') setWaitEdit(null);
                      update(setDraftBinding(draft, fieldName, binding));
                    }}
                    onCreateWorkflowInput={(workflowInput) => {
                      if (fieldName === 'waitMs') setWaitEdit(null);
                      setPendingWorkflowInputSchema(
                        addWorkflowInputField(draftWorkflowInputSchema, workflowInput),
                      );
                      update(
                        setDraftBinding(draft, fieldName, {
                          kind: 'WORKFLOW_INPUT',
                          inputName: workflowInput.name,
                        }),
                      );
                    }}
                  />
                );
                return pair ? (
                  <div key={`pair-${pair.key}`} className="grid grid-cols-2 gap-3">
                    {field(pair.xField, draft.bindingInputs[pair.xField])}
                    {field(pair.yField, draft.bindingInputs[pair.yField])}
                  </div>
                ) : (
                  field(name, input)
                );
              })}
            </InspectorSection>
          ) : null}

          {definition.switch ? (
            <InspectorSection
              icon={GitBranch}
              title="Switch routing"
              description="Compare one value and take the first matching branch. Connect a branch back through Switch to repeat; default can lead to End. Use Pause or Cancel to control a running loop."
              badge={switchRules(draft.config).length}
            >
              <div className="rounded-xl border border-border bg-background/45 p-3">
                <div className="mb-3 flex items-start gap-2.5">
                  <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                    <Zap className="size-3.5" />
                  </span>
                  <div>
                    <div className="flex items-center gap-1">
                      <p className="text-xs font-semibold text-foreground">Value to compare</p>
                      <InfoTooltip label="Switch value">
                        This can be a literal, workflow input, previous node output, or variable.
                      </InfoTooltip>
                    </div>
                  </div>
                </div>
                {switchValueInput ? (
                  <BindingSourceField
                    id="switch-value"
                    input={{ ...switchValueInput, name: 'Value to compare' }}
                    binding={draft.bindings.value}
                    workflow={workflow}
                    workflowInputSchema={draftWorkflowInputSchema}
                    consumerNodeId={node.id}
                    catalog={catalog}
                    errors={schemaIssues('binding', 'value')}
                    onChange={(binding) => update(setDraftBinding(draft, 'value', binding))}
                    onCreateWorkflowInput={(workflowInput: WorkflowInputField) => {
                      setPendingWorkflowInputSchema(
                        addWorkflowInputField(draftWorkflowInputSchema, workflowInput),
                      );
                      update(
                        setDraftBinding(draft, 'value', {
                          kind: 'WORKFLOW_INPUT',
                          inputName: workflowInput.name,
                        }),
                      );
                    }}
                  />
                ) : (
                  <p className="text-[11px] text-destructive">
                    The current catalog does not define the Switch value input.
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2 px-0.5">
                <span className="h-px flex-1 bg-border" />
                <span className="text-[10px] font-medium text-muted-foreground">
                  First match wins
                </span>
                <span className="h-px flex-1 bg-border" />
              </div>

              <div className="space-y-3">
                {switchRules(draft.config).map((rule, index, rules) => {
                  const operator = definition.switch!.operators.find(
                    ({ value }) => value === rule.operator,
                  );
                  const connectedTarget = connectedTargetFor(rule.id);
                  return (
                    <div
                      key={rule.id}
                      className="overflow-hidden rounded-xl border border-border bg-background/45"
                    >
                      <div className="flex items-center gap-2 border-b border-border bg-accent/15 px-3 py-2.5">
                        <span className="inline-flex min-w-0 flex-1 items-center gap-2 text-xs font-semibold text-foreground">
                          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-[10px] text-primary">
                            {index + 1}
                          </span>
                          Branch {index + 1}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            title="Move rule up"
                            aria-label={`Move rule ${index + 1} up`}
                            disabled={index === 0}
                            onClick={() => moveSwitchRule(index, -1)}
                            className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
                          >
                            <ArrowUp className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Move rule down"
                            aria-label={`Move rule ${index + 1} down`}
                            disabled={index === rules.length - 1}
                            onClick={() => moveSwitchRule(index, 1)}
                            className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
                          >
                            <ArrowDown className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Duplicate rule"
                            aria-label={`Duplicate rule ${index + 1}`}
                            onClick={() => duplicateSwitchRule(rule.id)}
                            className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            <CopyPlus className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Delete rule"
                            aria-label={`Delete rule ${index + 1}`}
                            disabled={rules.length <= definition.switch!.minimumRules}
                            onClick={() => deleteSwitchRule(rule.id)}
                            className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-30"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="space-y-3 p-3">
                        <label className="block space-y-1.5 text-[10px] font-medium text-muted-foreground">
                          <span className="flex items-center gap-1">
                            Condition
                            <InfoTooltip label={`Branch ${index + 1} condition`}>
                              {definition
                                .switch!.operators.filter(
                                  (option) =>
                                    option.value === rule.operator ||
                                    !switchLiteralType ||
                                    option.supportedTypes.includes(switchLiteralType),
                                )
                                .map(
                                  (option) =>
                                    `${switchOperatorLabel(option.value)}: ${SWITCH_OPERATOR_GUIDES[option.value] ?? 'Compare using this catalog-defined condition.'}`,
                                )
                                .join('\n')}
                            </InfoTooltip>
                          </span>
                          <select
                            aria-label={`Branch ${index + 1} condition`}
                            value={rule.operator}
                            onChange={(event) => changeSwitchOperator(rule.id, event.target.value)}
                            className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-primary"
                          >
                            {definition
                              .switch!.operators.filter(
                                (option) =>
                                  option.value === rule.operator ||
                                  !switchLiteralType ||
                                  option.supportedTypes.includes(switchLiteralType),
                              )
                              .map((option) => (
                                <option key={option.value} value={option.value}>
                                  {switchOperatorLabel(option.value)}
                                </option>
                              ))}
                          </select>
                        </label>
                        {operator?.operandCount === 1 ? (
                          <BindingSourceField
                            id={`switch-${rule.id}`}
                            input={{ ...definition.switch!.operand, name: 'Compare with' }}
                            binding={draft.bindings[rule.id]}
                            workflow={workflow}
                            workflowInputSchema={draftWorkflowInputSchema}
                            consumerNodeId={node.id}
                            catalog={catalog}
                            errors={schemaIssues('binding', rule.id)}
                            onChange={(binding) => update(setDraftBinding(draft, rule.id, binding))}
                            onCreateWorkflowInput={(workflowInput: WorkflowInputField) => {
                              setPendingWorkflowInputSchema(
                                addWorkflowInputField(draftWorkflowInputSchema, workflowInput),
                              );
                              update(
                                setDraftBinding(draft, rule.id, {
                                  kind: 'WORKFLOW_INPUT',
                                  inputName: workflowInput.name,
                                }),
                              );
                            }}
                          />
                        ) : (
                          <InfoTooltip label={`${switchOperatorLabel(rule.operator)} comparison`}>
                            “{switchOperatorLabel(rule.operator)}” checks the value directly; no
                            comparison value is needed.
                          </InfoTooltip>
                        )}
                        <div
                          className={`flex items-center gap-2 rounded-md px-2.5 py-2 text-[10px] ${
                            connectedTarget
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : 'bg-warning/10 text-warning'
                          }`}
                        >
                          <GitBranch className="size-3.5 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            {connectedTarget
                              ? `Continues to ${connectedTarget}`
                              : `Branch ${index + 1} is not connected on the canvas`}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 rounded-xl border border-dashed border-border bg-background/25 px-3 py-2.5">
                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-[10px] font-semibold text-muted-foreground">
                  D
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <p className="text-xs font-semibold text-foreground">Default branch</p>
                    <InfoTooltip label="Default branch">
                      Follow this branch when no rule matches. Connect it to a next step, such as
                      End. Rules are checked from top to bottom; the first match wins. A repeating
                      route must pass through Switch.
                    </InfoTooltip>
                  </div>
                  <p className="truncate text-[10px] text-muted-foreground">
                    {connectedTargetFor('default')
                      ? `Continues to ${connectedTargetFor('default')}`
                      : 'Not connected on the canvas'}
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="w-full border border-dashed border-border bg-background/25"
                disabled={switchRules(draft.config).length >= definition.switch.maximumRules}
                onClick={addSwitchRule}
              >
                <Plus /> Add branch
              </Button>
            </InspectorSection>
          ) : null}

          <InspectorSection
            icon={Settings2}
            title="Behavior and execution"
            description="Control failure behavior, timeout and retry overrides."
          >
            {hasErrorPolicy ? (
              <div className="space-y-2">
                <div className="flex items-center gap-1">
                  <p className="text-xs font-medium">On error</p>
                  <InfoTooltip label="On error">
                    Stop workflow: end this device execution when the node fails after eligible
                    retries. Use error branch: continue through its connected error output for a
                    handled failure. Connect that branch before running. Cancellation and internal
                    Runtime failures can still stop execution.
                  </InfoTooltip>
                </div>
                <div className="grid grid-cols-2 gap-2 rounded-lg bg-background/60 p-1 text-xs">
                  {(
                    [
                      ['STOP', 'Stop workflow'],
                      ['ERROR_BRANCH', 'Use error branch'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => update({ ...draft, errorPolicy: value })}
                      className={`h-8 rounded-md border px-2 text-[10px] font-medium transition-colors ${
                        draft.errorPolicy === value
                          ? 'border-primary/50 bg-primary/15 text-primary'
                          : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex items-center gap-1">
                <label htmlFor="node-post-delay" className="text-xs font-medium">
                  Delay after success
                </label>
                <InfoTooltip label="Delay after success">
                  {node.type === 'flow.end'
                    ? 'End has no next step, so this delay has no effect.'
                    : node.type === 'flow.delay'
                      ? 'Added after this node’s own delay. 0 means no extra delay.'
                      : node.type === 'flow.switch'
                        ? 'Wait before following the selected branch. 0 means no delay.'
                        : 'Wait before the next step. 0 means no delay.'}
                  {
                    '\nMilliseconds; 1000 ms = 1 second. Applied only after success, not after failures or between retries.'
                  }
                </InfoTooltip>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id="node-post-delay"
                  type="number"
                  min={0}
                  max={MAX_NODE_POST_DELAY_MS}
                  step={1}
                  value={
                    dirty && postDelayEdit ? postDelayEdit.text : String(draft.postDelayMs ?? 0)
                  }
                  aria-invalid={Boolean(postDelayIssue)}
                  aria-describedby={postDelayIssue ? 'node-post-delay-error' : undefined}
                  onChange={(event) => {
                    const text = event.target.value;
                    const value = text === '' ? 0 : Number(text);
                    const invalid =
                      event.target.validity.badInput ||
                      !Number.isInteger(value) ||
                      value < 0 ||
                      value > MAX_NODE_POST_DELAY_MS;
                    setPostDelayEdit({ text, invalid });
                    update({ ...draft, ...(invalid ? {} : { postDelayMs: value }) });
                  }}
                  className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:border-primary aria-invalid:border-destructive"
                />
                <span className="text-[10px] text-muted-foreground">ms</span>
              </div>
              <p
                id="node-post-delay-error"
                className="text-[10px] text-destructive"
                role={postDelayIssue ? 'alert' : undefined}
              >
                {postDelayIssue?.message}
              </p>
            </div>

            <details className="group rounded-lg bg-background/35">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-xs font-medium [&::-webkit-details-marker]:hidden">
                Run messages
                <InfoTooltip label="Run messages">
                  Optional static messages shown during workflow monitoring. Leave empty to disable.
                  Do not include secrets. Success means this node completed; verify app outcomes
                  separately.
                </InfoTooltip>
                <span className="ml-auto text-[9px] font-normal text-muted-foreground">
                  Optional
                </span>
                <ChevronDown className="size-3.5 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              <div className="space-y-3 bg-background/20 p-3">
                {(['success', 'failure'] as const).map((outcome) => {
                  const id = `node-message-${outcome}`;
                  const value = draft.messages?.[outcome] ?? '';
                  const error = draftIssues.find(
                    (entry) => entry.field === `messages.${outcome}`,
                  )?.message;
                  return (
                    <div key={outcome} className="space-y-1.5">
                      <div className="flex items-center gap-1">
                        <label htmlFor={id} className="text-[11px] font-medium text-foreground">
                          {outcome === 'success' ? 'On success' : 'On failure'}
                        </label>
                        <InfoTooltip label={outcome === 'success' ? 'On success' : 'On failure'}>
                          {outcome === 'success'
                            ? 'Show after this node completes successfully. Command success does not confirm an app’s business result.'
                            : 'Show for the final node failure, not each intermediate retry. A handled error can show this message while the workflow continues.'}
                          {
                            '\nLeave empty to disable. Static text only; variables and markup are not evaluated. Maximum 1024 UTF-8 bytes.'
                          }
                        </InfoTooltip>
                      </div>
                      <textarea
                        id={id}
                        rows={3}
                        value={value}
                        aria-invalid={Boolean(error)}
                        aria-describedby={`${id}-count${error ? ` ${id}-error` : ''}`}
                        onChange={(event) =>
                          update({
                            ...draft,
                            messages: { ...draft.messages, [outcome]: event.target.value },
                          })
                        }
                        className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 text-xs outline-none focus:border-primary aria-invalid:border-destructive"
                      />
                      <p id={`${id}-count`} className="text-[10px] text-muted-foreground">
                        {nodeMessageBytes(value)} / {MAX_NODE_MESSAGE_UTF8_BYTES} bytes
                      </p>
                      {error ? (
                        <p id={`${id}-error`} role="alert" className="text-[10px] text-destructive">
                          {error}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </details>

            <details className="group rounded-lg bg-background/35">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-xs font-medium [&::-webkit-details-marker]:hidden">
                Timeout &amp; retries
                <InfoTooltip label="Timeout & retries">
                  Adjust how long this node can run and when it may retry. Leave blank to use
                  defaults. Retries are limited to failures the Runtime considers safe to repeat; an
                  uncertain Android command is not automatically sent again.
                </InfoTooltip>
                <span className="ml-auto text-[9px] font-normal text-muted-foreground">
                  Optional
                </span>
                <ChevronDown className="size-3.5 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              <div className="space-y-3 bg-background/20 p-3">
                <div className="text-[10px] font-medium">
                  <div className="flex items-center gap-1">
                    <label htmlFor="node-timeout">Timeout</label>
                    <InfoTooltip label="Timeout">
                      Maximum time for each attempt, in milliseconds. 1000 ms = 1 second. This
                      includes waiting for the command response or the Delay node’s wait, not just
                      dispatch.
                    </InfoTooltip>
                    <span className="font-normal text-muted-foreground">
                      ms
                      {definition.defaultTimeoutMs
                        ? ` · default ${definition.defaultTimeoutMs}`
                        : ''}
                    </span>
                  </div>
                  <input
                    id="node-timeout"
                    type="number"
                    min={1}
                    max={600000}
                    value={draft.timeoutMs === undefined ? '' : String(draft.timeoutMs)}
                    placeholder={definition.defaultTimeoutMs?.toString() ?? 'Runtime default'}
                    onChange={(event) =>
                      update({
                        ...draft,
                        timeoutMs:
                          event.target.value === '' ? undefined : Number(event.target.value),
                      })
                    }
                    className="mt-1.5 h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:border-primary"
                  />
                </div>
                {httpNode ? (
                  <div className="space-y-2 text-xs">
                    One attempt — requests are not automatically retried{' '}
                    <InfoTooltip label="HTTP attempts">
                      A failed request can already have caused remote effects. Call API never
                      retries automatically.
                    </InfoTooltip>
                    {draft.retryPolicy &&
                      ((draft.retryPolicy.maxAttempts ?? 1) !== 1 ||
                        (draft.retryPolicy.delayMs ?? 0) !== 0) && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            update({ ...draft, retryPolicy: { maxAttempts: 1, delayMs: 0 } })
                          }
                        >
                          Reset to one attempt
                        </Button>
                      )}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5">
                    {[
                      [
                        'Max attempts',
                        'maxAttempts',
                        draft.retryPolicy?.maxAttempts,
                        '1',
                        'Includes the first attempt. 1 means no retries. Only eligible failures are retried.',
                      ],
                      [
                        'Retry delay',
                        'delayMs',
                        draft.retryPolicy?.delayMs,
                        '0 ms',
                        'Time between eligible attempts, in milliseconds.',
                      ],
                    ].map(([label, field, value, placeholder, help]) => (
                      <div key={String(field)} className="text-[10px] font-medium">
                        <div className="flex items-center gap-1">
                          <label htmlFor={`node-retry-${field}`}>{label}</label>
                          <InfoTooltip label={String(label)}>{help}</InfoTooltip>
                        </div>
                        <input
                          id={`node-retry-${field}`}
                          type="number"
                          value={value === undefined ? '' : String(value)}
                          placeholder={String(placeholder)}
                          onChange={(event) => {
                            const next =
                              event.target.value === '' ? undefined : Number(event.target.value);
                            update({
                              ...draft,
                              retryPolicy: { ...draft.retryPolicy, [String(field)]: next },
                            });
                          }}
                          className="mt-1.5 h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:border-primary"
                        />
                      </div>
                    ))}
                  </div>
                )}
                {draftIssues
                  .filter((entry) => entry.storage === 'execution' && entry.field !== 'postDelayMs')
                  .map((entry) => (
                    <p
                      key={`${entry.field}-${entry.message}`}
                      className="text-[10px] text-destructive"
                    >
                      {entry.message}
                    </p>
                  ))}
              </div>
            </details>
          </InspectorSection>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-3 border-t border-border/80 bg-panel/95 px-3.5 py-3 backdrop-blur text-xs">
        <div className="min-w-0 flex-1">
          {stale ? (
            <p className="truncate text-[10px] font-medium text-destructive">
              Draft is out of date
            </p>
          ) : draftIssues.length > 0 ? (
            <p className="truncate text-[10px] font-medium text-destructive">
              {draftIssues.length} {draftIssues.length === 1 ? 'field needs' : 'fields need'}{' '}
              attention
            </p>
          ) : dirty ? (
            <p className="truncate text-[10px] font-medium text-warning">Unsaved changes</p>
          ) : (
            <p className="truncate text-[10px] text-muted-foreground">No unsaved changes</p>
          )}
        </div>
        <Button size="sm" variant="ghost" disabled={!dirty} onClick={cancel}>
          Discard
        </Button>
        <Button size="sm" disabled={!dirty || stale || draftIssues.length > 0} onClick={save}>
          <Save /> Save
        </Button>
      </div>
    </section>
  );
}

export function NodeConfigurationInspector({
  catalog,
  workflow,
  workflowInputSchema,
  node,
  revision,
  issues,
  execute,
  onDirtyChange,
  onDuplicate,
  onDelete,
  onClose,
}: NodeConfigurationInspectorProps) {
  const definition = node ? catalog.find((candidate) => candidate.type === node.type) : undefined;
  if (!node || !definition) {
    return (
      <section className="h-full bg-panel" aria-label="Node configuration">
        <InspectorHeader onClose={onClose} />
        <p className="p-4 text-xs text-muted-foreground">
          {node ? 'Node definition is unavailable.' : 'Select a node to configure.'}
        </p>
      </section>
    );
  }
  return (
    <ConfiguredInspector
      key={node.id}
      definition={definition}
      catalog={catalog}
      workflow={workflow}
      workflowInputSchema={workflowInputSchema}
      node={node}
      revision={revision}
      issues={issues}
      execute={execute}
      onDirtyChange={onDirtyChange}
      onDuplicate={onDuplicate}
      onDelete={onDelete}
      onClose={onClose}
    />
  );
}
