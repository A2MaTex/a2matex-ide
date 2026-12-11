// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fixture from '../fixtures/find-element-workflow.json';
import example from '../../examples/find-element/compile-workflow.json';
import { parseNodeCatalogResponse } from '@electron/main/api/node-catalog.api';
import { toWorkflowNodeCatalog } from '@application/node-catalog/to-workflow-node-catalog';
import { toRuntimeEditorGraph } from '@application/runtime/to-runtime-editor-graph';
import { workflowDocumentSchema } from '@domain/project/workflow-document-schema';
import { bindingInputsFor } from '@domain/workflow/node-definition';
import { defaultNodeValuesFor } from '@domain/workflow/node-catalog';
import {
  configurationCommitPayload,
  createNodeConfigurationDraft,
  validateNodeConfigurationDraft,
} from '@domain/workflow/node-configuration-draft';
import { validateBindingReferences, validateWorkflow } from '@domain/workflow/workflow-validator';
import {
  findConfigSchema,
  FIND_SEARCH_DEFAULTS,
  initializeFindConfig,
} from '@domain/android-inspector/find-element-config';
import { nodeOutputOptions } from '@domain/workflow/binding-options';
import { applyWorkflowCommand } from '@domain/workflow/workflow-commands';
import { InMemoryProjectRepository } from '@infrastructure/persistence/in-memory-project-repository';
import { createProjectStore } from '@presentation/stores/project-store';
import { DEFAULT_WORKFLOW_PATH } from '@domain/project/project';
import { openStudioDatabase } from '@electron/main/persistence/studio-database';
import { SqliteLocalProjectRepository } from '@electron/main/adapters/project/sqlite-local-project-repository';
import { createCloudDraftPayload } from '@application/project/cloud-project-document';

const parsedCatalog = parseNodeCatalogResponse({
  data: { catalogHash: 'a'.repeat(64), nodes: fixture.catalog },
  statusCode: 200,
});
const catalog = toWorkflowNodeCatalog(parsedCatalog.nodes);
const graph = workflowDocumentSchema.parse(fixture.editorGraph);
const find = graph.nodes.find((n) => n.type === 'android.find_element')!;
const definition = catalog.find((n) => n.type === find.type)!;

describe('T31 contract and exact data', () => {
  it('recognizes the static Backend contract and keeps binding definitions isolated', () => {
    expect(example).toEqual({ editorGraph: fixture.editorGraph, inputSchema: fixture.inputSchema });
    expect(definition.findElement).toBeDefined();
    const before = JSON.stringify(catalog);
    const inputs = bindingInputsFor(definition, find.config);
    expect(Object.keys(inputs)).toEqual(['containerResourceId', 'keyword']);
    expect(inputs.keyword.valueSchema).toEqual({ type: 'string', minLength: 1 });
    expect(Object.keys(inputs.keyword.bindingKinds)).toEqual([
      'LITERAL',
      'WORKFLOW_INPUT',
      'NODE_OUTPUT',
      'FLOW_VARIABLE',
      'GLOBAL_VARIABLE',
    ]);
    inputs.keyword.bindingKinds.LITERAL!.fields.push('foreign');
    expect(JSON.stringify(bindingInputsFor(definition, find.config))).not.toContain('foreign');
    expect(JSON.stringify(catalog)).toBe(before);
    const malformed = structuredClone(parsedCatalog.nodes);
    delete malformed.find((n) => n.type === find.type)!.inputSchema.properties.keyword;
    const unsupported = toWorkflowNodeCatalog(malformed).find((n) => n.type === find.type)!;
    expect(unsupported.findElement).toBeUndefined();
    expect(
      validateNodeConfigurationDraft(
        createNodeConfigurationDraft(find, 0, unsupported),
        unsupported,
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('catalog configuration is unsupported'),
        }),
      ]),
    );
  });
  it('defaults new nodes explicitly and leaves saved partial/old data intact', () => {
    expect(defaultNodeValuesFor(definition).config).toEqual({
      match: 'CONTAINS',
      search: FIND_SEARCH_DEFAULTS,
    });
    const partial = {
      ...find,
      config: { match: 'EQ' },
      bindings: { keyword: { kind: 'FLOW_VARIABLE', name: '' } },
    };
    const draft = createNodeConfigurationDraft(partial, 0, definition);
    expect(draft.config).toEqual(partial.config);
    expect(draft.bindings).toEqual(partial.bindings);
    expect(initializeFindConfig(partial.config)).toEqual({
      match: 'EQ',
      search: FIND_SEARCH_DEFAULTS,
    });
    const old = { container: { steps: [] }, matchPolicy: 'FIRST' };
    expect(createNodeConfigurationDraft({ ...find, config: old }, 0, definition).config).toEqual(
      old,
    );
    expect(findConfigSchema.safeParse(old).success).toBe(false);
    const saved = { ...find.config, search: { maxScrolls: 0, settleMs: 0, durationMs: '' } };
    expect(initializeFindConfig(saved)).toEqual({
      ...saved,
      search: { ...FIND_SEARCH_DEFAULTS, ...saved.search },
    });
    expect(validateNodeConfigurationDraft(draft, definition).length).toBeGreaterThan(0);
  });
  it('rejects old fields/invalid search/Unicode and preserves exact valid values', () => {
    expect(findConfigSchema.safeParse(find.config).success).toBe(true);
    expect(
      validateNodeConfigurationDraft(createNodeConfigurationDraft(find, 0, definition), definition),
    ).toEqual([]);
    for (const search of [
      { ...FIND_SEARCH_DEFAULTS, maxScrolls: '' },
      { ...FIND_SEARCH_DEFAULTS, maxScrolls: -1 },
      { ...FIND_SEARCH_DEFAULTS, searchTimeoutMs: 0 },
      { ...FIND_SEARCH_DEFAULTS, distancePercent: 101 },
      { ...FIND_SEARCH_DEFAULTS, durationMs: 60001 },
      { ...FIND_SEARCH_DEFAULTS, settleMs: 0.5 },
      { ...FIND_SEARCH_DEFAULTS, gestureArea: {} },
    ])
      expect(findConfigSchema.safeParse({ ...find.config, search }).success).toBe(false);
    for (const value of ['', false, '\ud800']) {
      const draft = createNodeConfigurationDraft(find, 0, definition);
      draft.bindings.keyword = { kind: 'LITERAL', value };
      expect(validateNodeConfigurationDraft(draft, definition)).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'keyword', storage: 'binding' })]),
      );
    }
    const draft = createNodeConfigurationDraft(find, 0, definition);
    draft.bindings.keyword = { kind: 'LITERAL', value: '  Tiếng Việt 🐱  ' };
    draft.bindings.containerResourceId = { kind: 'LITERAL', value: 'homeLazyColumn' };
    expect(validateNodeConfigurationDraft(draft, definition)).toEqual([]);
    expect(configurationCommitPayload(draft, definition).bindings.keyword.value).toBe(
      '  Tiếng Việt 🐱  ',
    );
    draft.bindings.extra = { kind: 'LITERAL', value: 1 };
    expect(() =>
      applyWorkflowCommand(
        graph,
        {
          type: 'node.commitConfiguration',
          payload: configurationCommitPayload(draft, definition),
        },
        catalog,
      ),
    ).toThrow();
  });
});

describe('T31 composition and persistence', () => {
  it('round-trips through a disposable SQLite file and the actual Cloud authoring serializer', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'a2matex-t31-'));
    const filePath = path.join(directory, 'studio.sqlite3');
    let database = openStudioDatabase({ filePath });
    try {
      const memory = await new InMemoryProjectRepository().create({ name: 'T31 SQLite' });
      let repository = new SqliteLocalProjectRepository(database.connection);
      const created = await repository.create({
        accountScope: 't31-test',
        localId: memory.localId,
        document: { ...memory.document, workflows: { [DEFAULT_WORKFLOW_PATH]: graph } },
      });
      await repository.save({
        accountScope: 't31-test',
        localId: created.localId,
        expectedLocalRevision: created.draftState.localRevision,
        document: created.document,
        inputSchema: fixture.inputSchema,
      });
      database.close();
      database = openStudioDatabase({ filePath });
      repository = new SqliteLocalProjectRepository(database.connection);
      const reopened = (await repository.findById('t31-test', created.localId))!;
      expect(
        reopened.document.workflows[DEFAULT_WORKFLOW_PATH].nodes.find((n) => n.id === find.id)
          ?.config,
      ).toEqual(find.config);
      expect(reopened.draftState.inputSchema).toEqual(fixture.inputSchema);
      const payload = createCloudDraftPayload(reopened);
      expect(
        JSON.parse(JSON.stringify(payload)).editorGraph.nodes.find(
          (n: { id: string }) => n.id === find.id,
        ),
      ).toMatchObject({ config: find.config, bindings: find.bindings });
      expect(payload.inputSchema).toEqual(fixture.inputSchema);
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it('offers Find integer outputs to both actions and rejects bypass paths and wrong input types', () => {
    expect(
      validateWorkflow(graph, catalog, [], fixture.inputSchema).filter(
        (i) => i.severity === 'error',
      ),
    ).toEqual([]);
    for (const type of ['android.tap', 'android.long_press']) {
      const action = graph.nodes.find((n) => n.type === type)!;
      const input = bindingInputsFor(
        catalog.find((d) => d.type === type)!,
        action.config,
      ).x;
      expect(nodeOutputOptions(graph, action.id, input, catalog)).toEqual(
        expect.arrayContaining([
          { nodeId: find.id, nodeLabel: 'Find Element', field: 'x' },
          { nodeId: find.id, nodeLabel: 'Find Element', field: 'y' },
        ]),
      );
      const bypass = {
        ...graph,
        edges: [
          ...graph.edges,
          {
            id: 'bypass',
            sourceNodeId: find.id,
            sourcePort: 'error',
            targetNodeId: action.id,
          },
        ],
      };
      expect(nodeOutputOptions(bypass, action.id, input, catalog)).toEqual([]);
    }
    const wrongSchema = {
      ...fixture.inputSchema,
      properties: { ...fixture.inputSchema.properties, wantedTitle: { type: 'boolean' } },
    };
    expect(validateBindingReferences(graph, find, definition, catalog, wrongSchema)).toMatchObject([
      { propertyPath: 'bindings.keyword' },
    ]);
  });
  it('keeps nested configuration, input creation and common policies through commands, undo, local reopen and serialization', async () => {
    vi.useFakeTimers();
    const repository = new InMemoryProjectRepository();
    const snapshot = await repository.create({ name: 'T31 Find authoring' });
    const saved = await repository.save({
      localId: snapshot.localId,
      expectedLocalRevision: 0,
      document: { ...snapshot.document, workflows: { [DEFAULT_WORKFLOW_PATH]: graph } },
      inputSchema: fixture.inputSchema,
    });
    const store = createProjectStore(repository);
    try {
      await store.getState().open(saved.localId);
      const draft = createNodeConfigurationDraft(find, saved.draftState.localRevision, definition);
      draft.config.search = {
        ...FIND_SEARCH_DEFAULTS,
        maxScrolls: 0,
      };
      draft.timeoutMs = 90000;
      draft.postDelayMs = 100;
      draft.retryPolicy = { maxAttempts: 2, delayMs: 500 };
      draft.messages = { success: 'Found the item' };
      const command = {
        type: 'node.commitConfiguration' as const,
        payload: configurationCommitPayload(draft, definition),
      };
      expect(
        store
          .getState()
          .executeWorkflowCommand(DEFAULT_WORKFLOW_PATH, command, catalog, fixture.inputSchema),
      ).toBe(true);
      const current = () => store.getState().session!.snapshot;
      expect(
        current().document.workflows[DEFAULT_WORKFLOW_PATH].nodes.find((n) => n.id === find.id)
          ?.config,
      ).toEqual(draft.config);
      store.getState().undo();
      expect(
        current().document.workflows[DEFAULT_WORKFLOW_PATH].nodes.find((n) => n.id === find.id)
          ?.config,
      ).toEqual(find.config);
      store.getState().redo();
      expect(await store.getState().flushLocalSave()).toBe(true);
      const reopened = await repository.open(snapshot.localId);
      expect(toRuntimeEditorGraph(reopened.document.workflows[DEFAULT_WORKFLOW_PATH])).toEqual(
        toRuntimeEditorGraph(current().document.workflows[DEFAULT_WORKFLOW_PATH]),
      );
      expect(
        JSON.parse(JSON.stringify(reopened.document)).workflows[DEFAULT_WORKFLOW_PATH].nodes.find(
          (n: { id: string }) => n.id === find.id,
        ),
      ).toMatchObject({
        config: draft.config,
        bindings: draft.bindings,
        timeoutMs: 90000,
        postDelayMs: 100,
        messages: draft.messages,
      });
    } finally {
      store.getState().discard();
      vi.useRealTimers();
    }
  });
});
