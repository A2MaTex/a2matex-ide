import { describe, expect, it, vi } from 'vitest';
import { createRuntimeServices } from '@electron/main/runtime/create-runtime-services';
import type { RuntimeProcessManager } from '@electron/main/runtime/process/runtime-process-manager';
import type { RuntimeInfo } from '@application/runtime/runtime.types';
import { InMemoryProjectRepository } from '@infrastructure/persistence/in-memory-project-repository';
import { createProjectStore } from '@presentation/stores/project-store';
import { createCloudDraftPayload } from '@application/project/cloud-project-document';
import queryWorkflow from '../fixtures/element-query-workflow.json';
import queryCatalog from '../fixtures/element-query-catalog.json';
import { catalogNodeDefinitionSchema } from '@domain/node-catalog/node-catalog';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import { selectorTargetSpec } from '@domain/android-inspector/coordinate-targets';
import { defaultNodeValuesFor } from '@domain/workflow/node-catalog';
import { bindingInputsFor } from '@domain/workflow/node-definition';
import {
  configurationCommitPayload,
  createNodeConfigurationDraft,
  validateNodeConfigurationDraft,
} from '@domain/workflow/node-configuration-draft';
import { nodeOutputOptions } from '@domain/workflow/binding-options';
import {
  encodeWorkflowDocument,
  decodeWorkflowDocument,
} from '@domain/project/workflow-persistence';
import { toRuntimeEditorGraph } from '@application/runtime/to-runtime-editor-graph';
import { applyWorkflowCommand } from '@domain/workflow/workflow-commands';
import type { WorkflowBinding, WorkflowDocument, WorkflowNode } from '@domain/project/project';

// Backend T16 schemas, copied through the existing public catalog projection.
const catalog = toWorkflowNodeCatalog(
  queryCatalog.map((node) => catalogNodeDefinitionSchema.parse(node)),
);
const read = catalog.find((node) => node.type === 'android.read_text')!;
const check = catalog.find((node) => node.type === 'android.check_element')!;
function node(type: string, bindings: Record<string, WorkflowBinding> = {}): WorkflowNode {
  return {
    id: 'query',
    type,
    config: {},
    bindings: { selector_id: { kind: 'LITERAL', value: 'com.example:id/submit' }, ...bindings },
    errorPolicy: 'STOP',
    editor: { x: 0, y: 0 },
  };
}

describe('element query authoring contracts', () => {
  it('normalizes both schemas and enables string selection without a targeting mode', () => {
    expect(read.outputSchema?.properties.text.type).toBe('string');
    expect(check.outputSchema?.properties.exists.type).toBe('boolean');
    expect(read.defaultTimeoutMs).toBe(30000);
    expect(check.defaultTimeoutMs).toBe(330000);
    expect(check.bindingInputs?.waitMs.required).toBe(false);
    expect(check.bindingInputs?.waitMs.valueSchema).toMatchObject({
      type: 'integer',
      default: 0,
      minimum: 0,
      maximum: 300000,
    });
    for (const def of catalog) {
      expect(def.minimumRuntimeVersion).toBe('0.3.0');
      expect(Object.keys(def.bindingInputs!.selector_id.bindingKinds)).toHaveLength(5);
      expect(selectorTargetSpec(undefined, def.bindingInputs!, def.type)?.field).toBe(
        'selector_id',
      );
    }
    expect(selectorTargetSpec('SELECTOR_ID', read.bindingInputs!, 'android.tap')?.field).toBe(
      'selector_id',
    );
    expect(
      selectorTargetSpec('SELECTOR_ID', read.bindingInputs!, 'android.long_press')?.field,
    ).toBe('selector_id');
    expect(selectorTargetSpec('ABSOLUTE_PIXELS', read.bindingInputs!, 'android.tap')).toBeNull();
    expect(selectorTargetSpec(undefined, read.bindingInputs!, 'unrelated.node')).toBeNull();
  });
  it('preserves omission, explicit numeric values and all reference kinds at creation/draft/commit', () => {
    expect(defaultNodeValuesFor(check).bindings).not.toHaveProperty('waitMs');
    const waits: Array<WorkflowBinding | undefined> = [
      undefined,
      { kind: 'LITERAL', value: 0 },
      { kind: 'LITERAL', value: 1000 },
      { kind: 'WORKFLOW_INPUT', inputName: 'wait' },
      { kind: 'NODE_OUTPUT', nodeId: 'previous', field: 'durationMs' },
      { kind: 'FLOW_VARIABLE', name: 'wait' },
      { kind: 'GLOBAL_VARIABLE', name: 'wait' },
    ];
    for (const wait of waits) {
      const original = node(check.type, wait ? { waitMs: wait } : {});
      const draft = createNodeConfigurationDraft(original, 1, check);
      expect(draft.bindings.waitMs).toEqual(wait);
      expect(configurationCommitPayload(draft, check).bindings).toEqual(original.bindings);
      expect(validateNodeConfigurationDraft(draft, check)).toEqual([]);
    }
    const required = structuredClone(check);
    required.bindingInputs!.waitMs.required = true;
    expect(defaultNodeValuesFor(required).bindings.waitMs).toEqual({ kind: 'LITERAL', value: 0 });
    expect(createNodeConfigurationDraft(node(check.type), 1, required).bindings.waitMs).toEqual({
      kind: 'LITERAL',
      value: 0,
    });
    const inputs = bindingInputsFor(check, {});
    inputs.foreign = inputs.waitMs;
    expect(check.bindingInputs).not.toHaveProperty('foreign');
  });
  it('keeps malformed waits invalid and checks full selectors with JavaScript whitespace semantics', () => {
    for (const value of [null, '1000', true, -1, 1.5, 300001]) {
      const draft = createNodeConfigurationDraft(
        node(check.type, { waitMs: { kind: 'LITERAL', value } }),
        1,
        check,
      );
      expect(
        validateNodeConfigurationDraft(draft, check).some((issue) => issue.field === 'waitMs'),
      ).toBe(true);
    }
    for (const value of ['submit', 'com.example:id/a\u00a0b']) {
      const draft = createNodeConfigurationDraft(
        node(read.type, { selector_id: { kind: 'LITERAL', value } }),
        1,
        read,
      );
      expect(
        validateNodeConfigurationDraft(draft, read).some((issue) => issue.field === 'selector_id'),
      ).toBe(true);
    }
  });
  it('filters output types by execution order and round-trips bindings without config pollution', () => {
    const producer = { ...node(read.type), id: 'read' };
    const presence = { ...node(check.type), id: 'check' };
    const consumer = { ...node('android.input_text'), id: 'consumer' };
    const workflow: WorkflowDocument = {
      schemaVersion: 1,
      entryNodeId: 'read',
      nodes: [producer, presence, consumer],
      edges: [
        { id: 'e1', sourceNodeId: 'read', sourcePort: 'success', targetNodeId: 'check' },
        { id: 'e2', sourceNodeId: 'check', sourcePort: 'success', targetNodeId: 'consumer' },
      ],
    };
    const textInput = { ...read.bindingInputs!.selector_id, name: 'text' };
    expect(nodeOutputOptions(workflow, 'consumer', textInput, catalog)).toEqual([
      { nodeId: 'read', nodeLabel: 'Read Text', field: 'text' },
    ]);
    expect(
      nodeOutputOptions(
        workflow,
        'consumer',
        {
          name: 'value',
          required: true,
          bindingKinds: { NODE_OUTPUT: { fields: ['nodeId', 'field'] } },
        },
        catalog,
      ),
    ).toEqual([
      { nodeId: 'read', nodeLabel: 'Read Text', field: 'text' },
      { nodeId: 'check', nodeLabel: 'Check Element', field: 'exists' },
    ]);
    expect(nodeOutputOptions(workflow, 'read', textInput, catalog)).toEqual([]);
    consumer.bindings = { text: { kind: 'NODE_OUTPUT', nodeId: 'read', field: 'text' } };
    presence.bindings.waitMs = { kind: 'LITERAL', value: 0 };
    const reloaded = decodeWorkflowDocument(encodeWorkflowDocument(workflow));
    expect(reloaded).toEqual(workflow);
    expect(toRuntimeEditorGraph(reloaded).nodes).toEqual(workflow.nodes);
    const copied = applyWorkflowCommand(
      workflow,
      { type: 'node.duplicate', payload: { sourceNodeId: 'check', nodeId: 'copy' } },
      catalog,
    );
    expect(copied.nodes.find((n) => n.id === 'copy')).toMatchObject({
      config: {},
      bindings: presence.bindings,
    });
    const saved = configurationCommitPayload(
      createNodeConfigurationDraft(presence, 1, check),
      check,
    );
    const committed = applyWorkflowCommand(
      workflow,
      { type: 'node.commitConfiguration', payload: saved },
      catalog,
    );
    expect(committed.nodes.find((n) => n.id === 'check')?.bindings).toEqual(presence.bindings);
  });
});

describe('query project history', () => {
  it('preserves omitted and explicit wait through store undo/redo, save/reopen and Cloud payloads', async () => {
    vi.useFakeTimers();
    try {
      const repository = new InMemoryProjectRepository();
      const initial = await repository.create({ name: 'Public query fixture' });
      const path = initial.document.manifest.entryWorkflow;
      initial.document.workflows[path] = decodeWorkflowDocument(queryWorkflow);
      await repository.save({
        localId: initial.localId,
        expectedLocalRevision: initial.draftState.localRevision,
        document: initial.document,
      });
      const store = createProjectStore(repository);
      await store.getState().open(initial.localId);
      const current = () => store.getState().session!.snapshot.document.workflows[path];
      const savedQuery = () => current().nodes.find((n) => n.id === 'check')!;
      expect(savedQuery().bindings).not.toHaveProperty('waitMs');
      const draft = createNodeConfigurationDraft(
        savedQuery(),
        store.getState().session!.workingRevision,
        check,
      );
      draft.bindings.waitMs = { kind: 'LITERAL', value: 0 };
      expect(
        store
          .getState()
          .executeWorkflowCommand(
            path,
            { type: 'node.commitConfiguration', payload: configurationCommitPayload(draft, check) },
            catalog,
          ),
      ).toBe(true);
      store.getState().undo();
      expect(savedQuery().bindings).not.toHaveProperty('waitMs');
      store.getState().redo();
      expect(savedQuery().bindings.waitMs).toEqual({ kind: 'LITERAL', value: 0 });
      expect(await store.getState().flushLocalSave()).toBe(true);
      await store.getState().open(initial.localId);
      expect(savedQuery().bindings.waitMs).toEqual({ kind: 'LITERAL', value: 0 });
      const cloud = createCloudDraftPayload(store.getState().session!.snapshot);
      expect(cloud.editorGraph).toEqual(toRuntimeEditorGraph(current()));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('managed smoke graph serialization', () => {
  it('uses real query creation and commit helpers for the graph compiled by the managed smoke', () => {
    const workflow = decodeWorkflowDocument(queryWorkflow);
    for (const definition of catalog) {
      const source = workflow.nodes.find((n) => n.type === definition.type)!;
      const created = { ...source, ...defaultNodeValuesFor(definition) };
      const draft = createNodeConfigurationDraft(created, 1, definition);
      draft.bindings.selector_id = source.bindings.selector_id;
      const saved = configurationCommitPayload(draft, definition);
      expect(saved.config).toEqual(source.config);
      expect(saved.bindings).toEqual(source.bindings);
    }
    expect(toRuntimeEditorGraph(workflow)).toEqual(queryWorkflow);
  });
});

describe('query Runtime compatibility', () => {
  it('uses actual advertised support even when an older bundle has the same version', async () => {
    const compile = vi.fn(async () => ({ validation: { status: 'VALID' } }));
    const validate = vi.fn(async () => ({ status: 'VALID' }));
    const info: RuntimeInfo = {
      runtimeVersion: '0.3.0',
      runtimeIrFormatVersions: [1],
      supportedNodes: [],
    };
    const manager = {
      withReadyRuntime: async (
        work: (
          client: { compile: typeof compile; validate: typeof validate },
          current: RuntimeInfo,
        ) => unknown,
      ) => work({ compile, validate }, info),
    } as unknown as RuntimeProcessManager;
    const operations = createRuntimeServices(manager);
    const editorGraph = { nodes: [{ type: 'android.check_element' }] };
    await expect(
      operations.compile({
        editorGraph,
        inputSchema: {},
        projectId: 'public-test',
        sourceRevision: 1,
        workflowPath: 'workflows/main.workflow.json',
      }),
    ).rejects.toMatchObject({
      code: 'RUNTIME_INCOMPATIBLE',
    });
    await expect(operations.validate(editorGraph)).rejects.toMatchObject({
      code: 'RUNTIME_INCOMPATIBLE',
    });
    expect(compile).not.toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
    info.supportedNodes.push({
      type: 'android.check_element',
      runtimeHandler: 'android.check_element',
    });
    await operations.compile({
      editorGraph,
      inputSchema: {},
      projectId: 'public-test',
      sourceRevision: 1,
      workflowPath: 'workflows/main.workflow.json',
    });
    expect(compile).toHaveBeenCalledOnce();
  });
});
