// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeServices } from '@electron/main/runtime/create-runtime-services';
import type { RuntimeProcessManager } from '@electron/main/runtime/process/runtime-process-manager';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openStudioDatabase } from '@electron/main/persistence/studio-database';
import { SqliteLocalProjectRepository } from '@electron/main/adapters/project/sqlite-local-project-repository';
import { createCloudDraftPayload } from '@application/project/cloud-project-document';
import fixtureText from '../fixtures/set-variable-operations-parity.json?raw';
import rawDefinition from '../fixtures/set-variable-definition.json';
import targeting from '../fixtures/dynamic-targeting-workflow.json';
import http from '../fixtures/call-api-parity.json';
import reportText from '../fixtures/save-report-parity.json?raw';
import {
  catalogNodeDefinitionSchema,
  DEFAULT_NODE_CATALOG_RUNTIME_VERSION,
} from '@domain/node-catalog/node-catalog';
import { parseNodeCatalogResponse } from '@electron/main/api/node-catalog.api';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import { workflowDocumentSchema } from '@domain/project/workflow-document-schema';
import { bindingInputsFor } from '@domain/workflow/node-definition';
import { defaultNodeValuesFor } from '@domain/workflow/node-catalog';
import {
  createNodeConfigurationDraft,
  configurationCommitPayload,
  validateNodeConfigurationDraft,
} from '@domain/workflow/node-configuration-draft';
import { applyWorkflowCommand } from '@domain/workflow/workflow-commands';
import { validateWorkflow } from '@domain/workflow/workflow-validator';
import { nodeOutputOptions } from '@domain/workflow/binding-options';
import { compatibleWorkflowInputNames } from '@domain/workflow/workflow-inputs';
import {
  variableConfigShape,
  variableBindingInputs,
  newSetVariableValues,
  addVariableRow,
  editVariableRow,
} from '@domain/workflow/set-variable';
import { toRuntimeEditorGraph } from '@application/runtime/to-runtime-editor-graph';
import type { WorkflowNode } from '@domain/project/project';
import type { JsonValue } from '@shared/types/json-value';
import { InMemoryProjectRepository } from '@infrastructure/persistence/in-memory-project-repository';
import { createProjectStore } from '@presentation/stores/project-store';
import { DEFAULT_WORKFLOW_PATH } from '@domain/project/project';

const fixture: {
  editorGraph: JsonValue;
  inputSchema: JsonValue;
  cases: Array<{
    name: string;
    valid: boolean;
    nodeOverrides?: Record<string, Partial<WorkflowNode>>;
    definitionOverrides?: Record<string, Record<string, JsonValue>>;
  }>;
} = JSON.parse(fixtureText);
const remote = (nodes: unknown) =>
  parseNodeCatalogResponse({ statusCode: 200, data: { catalogHash: 'a'.repeat(64), nodes } }).nodes;
const base = catalogNodeDefinitionSchema
  .array()
  .parse(targeting.catalog)
  .filter((node) => node.type !== rawDefinition.type);
const catalog = toWorkflowNodeCatalog([...base, ...remote([rawDefinition])]);
const definition = catalog.find((node) => node.type === 'flow.set_variable')!;
const graph = workflowDocumentSchema.parse(fixture.editorGraph);
const node = graph.nodes.find((node) => node.id === 'set')!;

describe('T56 catalog and operation contracts', () => {
  it('accepts the real mixed metadata, rejects malformed descriptors and preserves legacy catalogs', () => {
    const report = JSON.parse(reportText);
    expect(remote([rawDefinition, http.definition, report.definition])).toHaveLength(3);
    const bad = structuredClone(rawDefinition);
    bad.inputSchema.dynamicInputs.variableOperand.bindingKeysFrom[0] = 'config.wrong';
    expect(() => remote([bad])).toThrow();
    const missing = structuredClone(rawDefinition);
    delete (
      missing.inputSchema.dynamicInputs.variableOperand.bindingKinds as Record<string, unknown>
    ).NODE_OUTPUT;
    expect(() => remote([missing])).toThrow();
    const malformedKinds = structuredClone(rawDefinition);
    malformedKinds.inputSchema.dynamicInputs.variableOperand.bindingKinds.NODE_OUTPUT.fields = [
      'inputName',
    ];
    expect(() => remote([malformedKinds])).toThrow();
    const oldOverride = fixture.cases.find((test) => test.definitionOverrides)!
      .definitionOverrides!['flow.set_variable']!;
    const legacy = toWorkflowNodeCatalog(remote([{ ...rawDefinition, ...oldOverride }]))[0]!;
    expect(legacy.setVariable).toBeUndefined();
    expect(Object.keys(bindingInputsFor(legacy, { name: 'old', scope: 'FLOW' }))).toEqual([
      'value',
    ]);
    expect(DEFAULT_NODE_CATALOG_RUNTIME_VERSION).toBe('0.5.0');
    expect(definition.minimumRuntimeVersion).toBe('0.5.0');
    expect(defaultNodeValuesFor(definition)).toEqual(newSetVariableValues());
  });
  it('matches all delivered Backend source cases using real workflow validation', () => {
    for (const test of fixture.cases) {
      const changed = structuredClone(graph);
      for (const [id, override] of Object.entries(test.nodeOverrides ?? {}))
        Object.assign(
          changed.nodes.find((node) => node.id === id)!,
          override,
        );
      let definitions = catalog;
      if (test.definitionOverrides)
        definitions = [
          ...catalog.filter((node) => node.type !== rawDefinition.type),
          ...toWorkflowNodeCatalog(
            remote([{ ...rawDefinition, ...test.definitionOverrides['flow.set_variable'] }]),
          ),
        ];
      const issues = validateWorkflow(changed, definitions, [], fixture.inputSchema);
      expect(issues.length === 0, test.name).toBe(test.valid);
    }
  });
  it('derives owned numeric/scalar descriptors with all five sources and integer compatibility', () => {
    const inputs = bindingInputsFor(definition, node.config);
    expect(inputs.initial).toMatchObject({ acceptInteger: true, valueSchema: { type: 'number' } });
    expect(Object.keys(inputs)).not.toContain('value');
    expect(Object.keys(inputs.initial!.bindingKinds)).toHaveLength(5);
    expect(compatibleWorkflowInputNames(fixture.inputSchema, inputs.initial!)).toContain(
      'quantity',
    );
    expect(nodeOutputOptions(graph, node.id, inputs.initial!, catalog)).toContainEqual(
      expect.objectContaining({ nodeId: 'delay', field: 'durationMs' }),
    );
    inputs.initial!.bindingKinds.LITERAL!.literalTypes!.push('string');
    expect(
      bindingInputsFor(definition, node.config).initial!.bindingKinds.LITERAL!.literalTypes,
    ).toEqual(['number']);
    const text = newSetVariableValues('BUILD_TEXT');
    expect(
      variableBindingInputs(text.config, definition.setVariable!.bindingKinds).part1!.valueSchema,
    ).toBeUndefined();
    expect(
      variableBindingInputs(text.config, definition.setVariable!.bindingKinds).part1!.bindingKinds
        .LITERAL!.literalTypes,
    ).toEqual(['string', 'number', 'boolean']);
    expect(
      nodeOutputOptions(
        { ...graph, nodes: [...graph.nodes, { ...node, id: 'another' }] },
        'another',
        inputs.initial!,
        catalog,
      ).some((option) => option.nodeId === 'set'),
    ).toBe(false);
  });
});
describe('T56 draft, commands and persistence', () => {
  it('keeps step identities/operators/sources and enforces both row limits', () => {
    const original = { config: node.config, bindings: node.bindings };
    const moved = editVariableRow(original, 0, 1);
    const config = variableConfigShape.parse(moved.config);
    expect(config.operation).toBe('CALCULATE');
    if (config.operation !== 'CALCULATE') throw new Error('wrong mode');
    expect(config.steps[1]).toEqual((node.config.steps as Array<JsonValue>)[0]);
    expect(moved.bindings).toEqual(node.bindings);
    const removed = editVariableRow(moved, 1, 0);
    expect(removed.bindings.price).toBeUndefined();
    const added = addVariableRow(removed);
    expect(added.bindings.quantity).toEqual(node.bindings.quantity);
    for (const operation of ['CALCULATE', 'BUILD_TEXT'] as const) {
      let values = newSetVariableValues(operation);
      for (let i = 0; i < 110; i++) values = addVariableRow(values);
      expect(Object.keys(values.bindings)).toHaveLength(100);
      expect(addVariableRow(values)).toEqual(values);
      const single = newSetVariableValues(operation);
      expect(editVariableRow(single, 0, 0)).toEqual(single);
    }
  });
  it('preserves omission and rejects command bypass, Unicode and value-size failures without coercion', () => {
    const old = {
      ...node,
      config: { name: 'old', scope: 'FLOW' },
      bindings: { value: { kind: 'LITERAL', value: false } },
    };
    const draft = createNodeConfigurationDraft(old, 0, definition);
    draft.config.name = 'renamed';
    const payload = configurationCommitPayload(draft, definition);
    expect(payload.config).not.toHaveProperty('operation');
    expect(payload.bindings.value!.value).toBe(false);
    const invalid = structuredClone(node);
    invalid.bindings.initial = { kind: 'LITERAL', value: '12.5' };
    const bad = createNodeConfigurationDraft(invalid, 0, definition);
    expect(validateNodeConfigurationDraft(bad, definition).length).toBeGreaterThan(0);
    expect(() =>
      applyWorkflowCommand(
        graph,
        { type: 'node.commitConfiguration', payload: configurationCommitPayload(bad, definition) },
        catalog,
      ),
    ).toThrow();
    for (const value of ['\ud800', Number.POSITIVE_INFINITY, 'x'.repeat(65536)]) {
      const changed = createNodeConfigurationDraft(
        { ...old, bindings: { value: { kind: 'LITERAL', value } } },
        0,
        definition,
      );
      expect(validateNodeConfigurationDraft(changed, definition).length).toBeGreaterThan(0);
    }
    const large = createNodeConfigurationDraft(
      { ...old, bindings: { value: { kind: 'LITERAL', value: 1e21 } } },
      0,
      definition,
    );
    expect(validateNodeConfigurationDraft(large, definition)).toEqual([]);
  });
  it('rejects old or missing executable operation support before forwarding, retaining legacy assignment', async () => {
    const client = { validate: vi.fn(), compile: vi.fn() };
    let runtimeVersion = '0.4.0';
    let handler = node.type;
    const manager = {
      withReadyRuntime: (callback: (client: unknown, info: unknown) => unknown) =>
        Promise.resolve().then(() =>
          callback(client, {
            runtimeVersion,
            supportedNodes: graph.nodes.map(({ type }) => ({
              type,
              runtimeHandler: type === node.type ? handler : type,
            })),
          }),
        ),
    } as unknown as RuntimeProcessManager;
    const operations = createRuntimeServices(manager);
    const input = {
      editorGraph: toRuntimeEditorGraph(graph),
      inputSchema: fixture.inputSchema as Record<string, JsonValue>,
      projectId: 'p',
      sourceRevision: 1,
      workflowPath: DEFAULT_WORKFLOW_PATH,
    };
    await expect(operations.validate(input.editorGraph)).rejects.toMatchObject({
      code: 'RUNTIME_INCOMPATIBLE',
      message: expect.stringContaining('0.5.0'),
    });
    await expect(operations.compile(input)).rejects.toMatchObject({ code: 'RUNTIME_INCOMPATIBLE' });
    expect(client.validate).not.toHaveBeenCalled();
    expect(client.compile).not.toHaveBeenCalled();
    runtimeVersion = '0.5.0';
    handler = 'unsupported';
    await expect(operations.compile(input)).rejects.toMatchObject({ code: 'RUNTIME_INCOMPATIBLE' });
    handler = node.type;
    await operations.compile(input);
    expect(client.compile).toHaveBeenCalledWith({
      editorGraph: input.editorGraph,
      inputSchema: input.inputSchema,
    });
    runtimeVersion = '0.4.0';
    const legacy = structuredClone(graph);
    Object.assign(
      legacy.nodes.find((entry) => entry.id === node.id)!,
      {
        config: { name: 'old', scope: 'FLOW' },
        bindings: { value: { kind: 'LITERAL', value: 1 } },
      },
    );
    await operations.validate(toRuntimeEditorGraph(legacy));
    expect(client.validate).toHaveBeenCalledTimes(1);
  });
  it('reopens the exact confirmed operations and bindings from SQLite and Cloud serialization', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'a2matex-t56-'));
    const filePath = path.join(directory, 'studio.sqlite3');
    let db = openStudioDatabase({ filePath });
    try {
      const initial = await new InMemoryProjectRepository().create({ name: 'Variables' });
      const repo = new SqliteLocalProjectRepository(db.connection);
      const project = await repo.create({
        accountScope: 't56',
        localId: initial.localId,
        document: { ...initial.document, workflows: { [DEFAULT_WORKFLOW_PATH]: graph } },
      });
      await repo.save({
        accountScope: 't56',
        localId: project.localId,
        expectedLocalRevision: project.draftState.localRevision,
        document: project.document,
        inputSchema: fixture.inputSchema,
      });
      db.close();
      db = openStudioDatabase({ filePath });
      const reopened = (await new SqliteLocalProjectRepository(db.connection).findById(
        't56',
        project.localId,
      ))!;
      expect(createCloudDraftPayload(reopened).editorGraph).toEqual(toRuntimeEditorGraph(graph));
      expect(reopened.draftState.inputSchema).toEqual(fixture.inputSchema);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it('commits once, undoes/redoes and reloads exact active data through the existing project store', async () => {
    vi.useFakeTimers();
    const repo = new InMemoryProjectRepository();
    const created = await repo.create({ name: 'Variable operations' });
    const saved = await repo.save({
      localId: created.localId,
      expectedLocalRevision: 0,
      document: { ...created.document, workflows: { [DEFAULT_WORKFLOW_PATH]: graph } },
      inputSchema: fixture.inputSchema,
    });
    const store = createProjectStore(repo);
    try {
      await store.getState().open(saved.localId);
      const draft = createNodeConfigurationDraft(node, saved.draftState.localRevision, definition);
      const moved = editVariableRow(draft, 0, 1);
      Object.assign(draft, moved);
      expect(
        store.getState().executeWorkflowCommand(
          DEFAULT_WORKFLOW_PATH,
          {
            type: 'node.commitConfiguration',
            payload: configurationCommitPayload(draft, definition),
          },
          catalog,
          fixture.inputSchema,
        ),
      ).toBe(true);
      const current = () =>
        store.getState().session!.snapshot.document.workflows[DEFAULT_WORKFLOW_PATH]!;
      expect(current().nodes.find((entry) => entry.id === node.id)!.config).toEqual(moved.config);
      store.getState().undo();
      expect(current().nodes.find((entry) => entry.id === node.id)!.config).toEqual(node.config);
      store.getState().redo();
      expect(await store.getState().flushLocalSave()).toBe(true);
      const reopened = await repo.open(saved.localId);
      const reloaded = reopened.document.workflows[DEFAULT_WORKFLOW_PATH]!;
      expect(reloaded.nodes.find((entry) => entry.id === node.id)).toMatchObject(moved);
      expect(toRuntimeEditorGraph(reloaded)).toEqual(toRuntimeEditorGraph(current()));
    } finally {
      store.getState().discard();
      vi.useRealTimers();
    }
  });
});
