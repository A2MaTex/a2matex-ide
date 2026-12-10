import { validateWorkflowBinding } from '@domain/workflow/workflow-binding';
import { validateObjectValue } from '@domain/schema/object-value-schema';
import { describe, expect, it, vi } from 'vitest';
import fixture from '../fixtures/dynamic-targeting-workflow.json';
import {
  catalogObjectSchema,
  catalogNodeDefinitionSchema,
  DEFAULT_NODE_CATALOG_RUNTIME_VERSION,
} from '@domain/node-catalog/node-catalog';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import { bindingInputsFor } from '@domain/workflow/node-definition';
import {
  createNodeConfigurationDraft,
  configurationCommitPayload,
  selectDraftTargetMode,
  setDraftBinding,
  validateNodeConfigurationDraft,
} from '@domain/workflow/node-configuration-draft';
import { nodeOutputOptions } from '@domain/workflow/binding-options';
import { compatibleWorkflowInputNames } from '@domain/workflow/workflow-inputs';
import { validateBindingReferences, validateWorkflow } from '@domain/workflow/workflow-validator';
import { workflowDocumentSchema } from '@domain/project/workflow-document-schema';
import { toRuntimeEditorGraph } from '@application/runtime/to-runtime-editor-graph';
import { applyWorkflowCommand } from '@domain/workflow/workflow-commands';
import { createProjectStore } from '@presentation/stores/project-store';
import { InMemoryProjectRepository } from '@infrastructure/persistence/in-memory-project-repository';
import { DEFAULT_WORKFLOW_PATH } from '@domain/project/project';
import { parseNodeCatalogResponse } from '@electron/main/api/node-catalog.api';

const catalog = toWorkflowNodeCatalog(
  fixture.catalog.map((node) => catalogNodeDefinitionSchema.parse(node)),
);
const workflow = workflowDocumentSchema.parse(fixture.editorGraph);
const tap = catalog.find((node) => node.type === 'android.tap')!;
const target = workflow.nodes.find((node) => node.type === tap.type)!;
const kinds = ['LITERAL', 'WORKFLOW_INPUT', 'NODE_OUTPUT', 'FLOW_VARIABLE', 'GLOBAL_VARIABLE'];

describe('T27 catalog and exact scalar compatibility', () => {
  it('loads a mixed Backend catalog with Find Element and preserves all Tap sources', () => {
    const selectorOperand = {
      bindingKeyFrom: [
        'config.container.steps[].predicates[].inputKey',
        'config.item.steps[].predicates[].inputKey',
        'config.conditions[].steps[].predicates[].inputKey',
        'config.target.query.steps[].predicates[].inputKey',
      ],
      valueTypeFrom: 'predicate.attribute',
      bindingKinds: kinds,
    };
    const wireNodes = fixture.catalog.map(({ displayName, targeting, bindingKinds, ...node }) => ({
      ...node,
      name: displayName,
      editorHints: { bindingKinds, ...(targeting ? { targeting } : {}) },
    }));
    const findNode = {
      ...wireNodes[0],
      type: 'android.find_element',
      name: 'Find Element',
      runtimeHandler: 'android.find_element',
      minimumRuntimeVersion: '0.4.0',
      configSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      inputSchema: {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
        dynamicInputs: { selectorOperand },
      },
      editorHints: { bindingKinds: kinds },
    };
    const parsed = parseNodeCatalogResponse({
      data: { catalogHash: 'a'.repeat(64), nodes: [...wireNodes, findNode] },
      statusCode: 200,
    });
    expect(
      parsed.nodes.find((node) => node.type === findNode.type)?.inputSchema.dynamicInputs,
    ).toEqual({ selectorOperand });
    const mixedCatalog = toWorkflowNodeCatalog(parsed.nodes);
    const mixedTap = mixedCatalog.find((node) => node.type === tap.type)!;
    for (const mode of mixedTap.targeting!.modes) {
      for (const input of Object.values(bindingInputsFor(mixedTap, { targetMode: mode.mode }))) {
        expect(Object.keys(input.bindingKinds)).toEqual(kinds);
      }
    }
    const ruleOperand = {
      bindingKeyFrom: 'config.rules[].id',
      operandCountFrom: 'config.rules[].operator',
      bindingKinds: { LITERAL: { fields: ['value'] } },
    };
    expect(
      catalogObjectSchema.parse({
        ...findNode.inputSchema,
        dynamicInputs: { ruleOperand },
      }).dynamicInputs,
    ).toEqual({ ruleOperand });
    expect(
      catalogObjectSchema.safeParse({
        ...findNode.inputSchema,
        dynamicInputs: { selectorOperand: { ...selectorOperand, bindingKinds: ['UNKNOWN'] } },
      }).success,
    ).toBe(false);
  });

  it('derives all selected-mode inputs without shared mutable maps or hidden fullscreen fields', () => {
    expect(DEFAULT_NODE_CATALOG_RUNTIME_VERSION).toBe('0.4.0');
    for (const definition of catalog.filter((node) => node.targeting)) {
      for (const mode of definition.targeting!.modes) {
        const inputs = bindingInputsFor(definition, { targetMode: mode.mode });
        expect(Object.keys(inputs)).toEqual(Object.keys(mode.bindingSchema.properties));
        for (const input of Object.values(inputs)) {
          expect(Object.keys(input.bindingKinds)).toEqual(kinds);
          expect(input.required).toBe(true);
          input.bindingKinds.LITERAL!.fields.push('foreign');
        }
        expect(
          JSON.stringify(bindingInputsFor(definition, { targetMode: mode.mode })),
        ).not.toContain('foreign');
      }
    }
    const raw = structuredClone(fixture.catalog[0]);
    const oldTap = toWorkflowNodeCatalog([
      catalogNodeDefinitionSchema.parse({ ...raw, bindingKinds: undefined }),
    ])[0];
    expect(Object.keys(bindingInputsFor(oldTap, target.config).x.bindingKinds)).toEqual([
      'LITERAL',
    ]);
    expect(bindingInputsFor(tap, { targetMode: 'UNKNOWN' })).toEqual({});
    const ordinary = catalog.find((node) => node.type === 'flow.delay')!;
    bindingInputsFor(ordinary, {}).foreign = bindingInputsFor(ordinary, {}).durationMs;
    expect(bindingInputsFor(ordinary, {})).not.toHaveProperty('foreign');
    expect(
      Object.keys(
        bindingInputsFor(
          catalog.find((node) => node.type === 'android.read_text')!,
          {},
        ).selector_id.bindingKinds,
      ),
    ).toEqual(kinds);
  });

  it('filters required integer inputs and dominating required outputs using existing helpers', () => {
    const input = bindingInputsFor(tap, target.config).x;
    const schema = {
      type: 'object',
      properties: {
        integer: { type: 'integer' },
        optional: { type: 'integer' },
        decimal: { type: 'number' },
        text: { type: 'string' },
        boolean: { type: 'boolean' },
      },
      required: ['integer', 'decimal', 'text', 'boolean'],
      additionalProperties: false,
    };
    expect(compatibleWorkflowInputNames(schema, input)).toEqual(['integer']);
    expect(nodeOutputOptions(workflow, target.id, input, catalog)).toEqual([
      { nodeId: 'producer', nodeLabel: 'Delay', field: 'durationMs' },
    ]);
    const bypass = structuredClone(workflow);
    bypass.edges.push({
      id: 'bypass',
      sourceNodeId: 'producer',
      sourcePort: 'error',
      targetNodeId: target.id,
    });
    expect(nodeOutputOptions(bypass, target.id, input, catalog)).toEqual([]);
    const invalid = {
      ...target,
      bindings: { ...target.bindings, x: { kind: 'NODE_OUTPUT', nodeId: 'later', field: 'x' } },
    };
    expect(
      validateBindingReferences(workflow, invalid, tap, catalog, fixture.inputSchema),
    ).toMatchObject([{ propertyPath: 'bindings.x', code: 'BINDING_SOURCE_INVALID' }]);
    const variable = {
      ...target,
      bindings: {
        x: { kind: 'FLOW_VARIABLE', name: 'notAssigned' },
        y: { kind: 'GLOBAL_VARIABLE', name: 'shared' },
      },
    };
    expect(
      validateBindingReferences(workflow, variable, tap, catalog, fixture.inputSchema),
    ).toEqual([]);
    expect(
      validateNodeConfigurationDraft(createNodeConfigurationDraft(variable, 0, tap), tap),
    ).toEqual([]);
    expect(
      validateWorkflow(workflow, catalog, [], fixture.inputSchema).filter(
        (issue) => issue.severity === 'error',
      ),
    ).toEqual([]);
  });
});

describe('T27 draft and document round trips', () => {
  it('preserves complete/incomplete references, mode no-op and explicit mode reset', () => {
    const draft = createNodeConfigurationDraft(target, 0, tap);
    expect(draft.bindings).toEqual(target.bindings);
    expect(selectDraftTargetMode(draft, tap, 'ABSOLUTE_PIXELS')).toBe(draft);
    const incomplete = {
      ...target,
      bindings: { ...target.bindings, x: { kind: 'NODE_OUTPUT', nodeId: '', field: '' } },
    };
    const opened = createNodeConfigurationDraft(incomplete, 0, tap);
    expect(opened.bindings.x).toEqual(incomplete.bindings.x);
    expect(configurationCommitPayload(opened, tap).bindings.x).toEqual(incomplete.bindings.x);
    expect(validateNodeConfigurationDraft(opened, tap)).toMatchObject([
      { field: 'x', storage: 'binding' },
    ]);
    const changed = selectDraftTargetMode(draft, tap, 'SCREEN_PERCENT');
    expect(changed.bindings).not.toHaveProperty('x');
    expect(changed.bindings).not.toHaveProperty('y');
    expect(Object.keys(changed.bindings)).toEqual(['xPercent', 'yPercent']);
    const screenshot = catalog.find((node) => node.type === 'android.screenshot')!;
    const crop = createNodeConfigurationDraft(
      {
        ...target,
        type: screenshot.type,
        bindings: {
          startX: { kind: 'FLOW_VARIABLE', name: 'left' },
          startY: { kind: 'LITERAL', value: 1 },
          endX: { kind: 'LITERAL', value: 20 },
          endY: { kind: 'LITERAL', value: 30 },
        },
      },
      0,
      screenshot,
    );
    expect(selectDraftTargetMode(crop, screenshot, 'FULL_SCREEN').bindings).toEqual({});
  });

  it('keeps source envelopes through commit, duplicate and the shared serializer', () => {
    const before = structuredClone(workflow);
    const changed = setDraftBinding(createNodeConfigurationDraft(target, 0, tap), 'y', {
      kind: 'GLOBAL_VARIABLE',
      name: 'position',
    });
    const command = {
      type: 'node.commitConfiguration' as const,
      payload: configurationCommitPayload(changed, tap),
    };
    const after = applyWorkflowCommand(before, command, catalog);
    expect(before.nodes.find((node) => node.id === target.id)!.bindings).toEqual(target.bindings);
    // Local JSON round trips preserve owned source envelopes.
    for (const snapshot of [after, before, after]) {
      const reopened = workflowDocumentSchema.parse(JSON.parse(JSON.stringify(snapshot)));
      expect(toRuntimeEditorGraph(reopened)).toEqual(toRuntimeEditorGraph(snapshot));
    }
    const duplicate = applyWorkflowCommand(
      after,
      { type: 'node.duplicate', payload: { sourceNodeId: target.id, nodeId: 'copy' } },
      catalog,
    );
    expect(duplicate.nodes.find((node) => node.id === 'copy')!.bindings.x).toEqual({
      kind: 'NODE_OUTPUT',
      nodeId: 'producer',
      field: 'durationMs',
    });
    expect(toRuntimeEditorGraph(after).nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: target.id, bindings: changed.bindings }),
      ]),
    );
  });
});

it('uses actual project history and persistence for targeting bindings and the input schema', async () => {
  vi.useFakeTimers();
  const repository = new InMemoryProjectRepository();
  const snapshot = await repository.create({ name: 'T27 controlled project' });
  const document = { ...snapshot.document, workflows: { [DEFAULT_WORKFLOW_PATH]: workflow } };
  const saved = await repository.save({
    localId: snapshot.localId,
    expectedLocalRevision: 0,
    document,
    inputSchema: fixture.inputSchema,
  });
  const store = createProjectStore(repository);
  try {
    expect(await store.getState().open(saved.localId)).not.toBeNull();
    const draft = setDraftBinding(
      createNodeConfigurationDraft(target, saved.draftState.localRevision, tap),
      'y',
      { kind: 'WORKFLOW_INPUT', inputName: 'newY' },
    );
    const inputSchema = {
      type: 'object',
      properties: { newY: { type: 'integer' } },
      required: ['newY'],
      additionalProperties: false,
    };
    expect(
      store
        .getState()
        .executeWorkflowCommand(
          DEFAULT_WORKFLOW_PATH,
          { type: 'node.commitConfiguration', payload: configurationCommitPayload(draft, tap) },
          catalog,
          inputSchema,
        ),
    ).toBe(true);
    const current = () => store.getState().session!.snapshot;
    const bindings = () =>
      current().document.workflows[DEFAULT_WORKFLOW_PATH].nodes.find((n) => n.id === target.id)!
        .bindings;
    expect(bindings().y).toEqual({ kind: 'WORKFLOW_INPUT', inputName: 'newY' });
    store.getState().undo();
    expect(bindings()).toEqual(target.bindings);
    expect(current().draftState.inputSchema).toEqual(fixture.inputSchema);
    store.getState().redo();
    expect(bindings().y).toEqual({ kind: 'WORKFLOW_INPUT', inputName: 'newY' });
    expect(current().draftState.inputSchema).toEqual(inputSchema);
    expect(await store.getState().flushLocalSave()).toBe(true);
    const reopened = await repository.open(snapshot.localId);
    expect(toRuntimeEditorGraph(reopened.document.workflows[DEFAULT_WORKFLOW_PATH])).toEqual(
      toRuntimeEditorGraph(current().document.workflows[DEFAULT_WORKFLOW_PATH]),
    );
    expect(reopened.draftState.inputSchema).toEqual(inputSchema);
  } finally {
    store.getState().discard();
    vi.useRealTimers();
  }
});

it('uses readable shared errors without exposing binding keys or changing issue paths', () => {
  const internalKey = '11cb244-1750-4f09-a26b-379667eb36ad';
  const input = {
    ...bindingInputsFor(tap, { targetMode: 'ABSOLUTE_PIXELS' }).x,
    name: internalKey,
    bindingKinds: {
      LITERAL: { fields: ['value'] },
      WORKFLOW_INPUT: { fields: ['inputName'] },
      NODE_OUTPUT: { fields: ['nodeId', 'field'] },
      FLOW_VARIABLE: { fields: ['name'] },
      GLOBAL_VARIABLE: { fields: ['name'] },
    },
  };
  const cases = [
    [undefined, 'Enter a value or choose a value source.'],
    [{ kind: 'WORKFLOW_INPUT', inputName: '' }, 'Select a workflow input.'],
    [{ kind: 'NODE_OUTPUT', nodeId: '', field: '' }, 'Select a node and output.'],
    [{ kind: 'LITERAL', value: -1 }, 'Enter a whole number from 0 to 100000.'],
    [
      { kind: 'FLOW_VARIABLE', name: 'bad name' },
      'Enter a variable name starting with a letter or underscore, using only letters, numbers and underscores (up to 100 characters).',
    ],
    [
      { kind: 'GLOBAL_VARIABLE', name: '' },
      'Enter a variable name starting with a letter or underscore, using only letters, numbers and underscores (up to 100 characters).',
    ],
  ] as const;
  for (const [binding, message] of cases) {
    const result = validateWorkflowBinding(binding, input);
    expect(result).toEqual([message]);
    expect(result.join(' ')).not.toContain(internalKey);
  }
  expect(validateWorkflowBinding({ kind: 'LITERAL', value: 0 }, input)).toEqual([]);
  const errors = validateObjectValue(
    {
      type: 'object',
      properties: { durationMs: { type: 'integer', minimum: 1, maximum: 60000 } },
      required: ['durationMs'],
      additionalProperties: false,
    },
    { durationMs: 0 },
  );
  expect(errors).toEqual([
    { field: 'durationMs', code: 'invalid', message: 'Enter a whole number from 1 to 60000.' },
  ]);
  for (const [schema, value, message] of [
    [{ type: 'string', minLength: 1 }, '', 'Enter nonempty, valid text.'],
    [
      { type: 'string', enum: ['KEYCODE_ENTER', 'KEYCODE_SEARCH'] },
      'OTHER',
      'Choose an option from the list.',
    ],
    [{ type: 'boolean' }, 'true', 'Choose true or false.'],
    [
      { type: 'integer', minimum: 0, maximum: 300000 },
      300001,
      'Enter a whole number from 0 to 300000.',
    ],
    [{ type: 'number' }, '1', 'Enter a number.'],
  ] as const) {
    const errors = validateObjectValue(
      {
        type: 'object',
        properties: { [internalKey]: schema },
        required: [internalKey],
        additionalProperties: false,
      },
      { [internalKey]: value },
    );
    expect(errors).toEqual([{ field: internalKey, code: 'invalid', message }]);
    expect(errors.map((issue) => issue.message).join(' ')).not.toContain(internalKey);
  }
  const draft = createNodeConfigurationDraft(target, 0, tap);
  draft.retryPolicy = { maxAttempts: 4, delayMs: 60001 };
  expect(validateNodeConfigurationDraft(draft, tap)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'maxAttempts',
        message: 'Enter a whole number of total attempts from 1 to 3.',
      }),
      expect.objectContaining({
        field: 'delayMs',
        message: 'Enter a whole-number retry delay from 0 to 60000 ms.',
      }),
    ]),
  );
});
