// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fixtureText from '../fixtures/save-report-parity.json?raw';
import type Fixture from '../fixtures/save-report-parity.json';
const fixture: typeof Fixture = JSON.parse(fixtureText);
import targeting from '../fixtures/dynamic-targeting-workflow.json';
import find from '../fixtures/find-item-workflow.json';
import http from '../fixtures/call-api-parity.json';
import switchDefinition from '../fixtures/save-report-switch.json';
import example from '../../examples/save-report/compile-workflow.json';
import { catalogNodeDefinitionSchema } from '@domain/node-catalog/node-catalog';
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
import { validateWorkflow } from '@domain/workflow/workflow-validator';
import { applyWorkflowCommand } from '@domain/workflow/workflow-commands';
import {
  newSaveReportValues,
  reportColumns,
  saveReportConfigSchema,
  nextReportInputKey,
  reportRowsSchema,
  validateSaveReportConfiguration,
} from '@domain/workflow/save-report';
import { nodeOutputOptions } from '@domain/workflow/binding-options';
import { compatibleWorkflowInputNames } from '@domain/workflow/workflow-inputs';
import type { WorkflowNode } from '@domain/project/project';
import { DEFAULT_WORKFLOW_PATH } from '@domain/project/project';
import { InMemoryProjectRepository } from '@infrastructure/persistence/in-memory-project-repository';
import { createProjectStore } from '@presentation/stores/project-store';
import { openStudioDatabase } from '@electron/main/persistence/studio-database';
import { SqliteLocalProjectRepository } from '@electron/main/adapters/project/sqlite-local-project-repository';
import { createCloudDraftPayload } from '@application/project/cloud-project-document';
import { createRuntimeServices } from '@electron/main/runtime/create-runtime-services';
import type { RuntimeProcessManager } from '@electron/main/runtime/process/runtime-process-manager';

const targetingRemote = catalogNodeDefinitionSchema
  .array()
  .parse(targeting.catalog)
  .map(({ displayName, bindingKinds, targeting, ...node }) => ({
    ...node,
    name: displayName,
    editorHints: { bindingKinds, ...(targeting ? { targeting } : {}) },
  }));
const rawCatalog = [
  ...new Map(
    [
      ...targetingRemote,
      ...find.catalog,
      http.definition,
      switchDefinition,
      fixture.definition,
    ].map((node) => [node.type, node]),
  ).values(),
];
const remote = (nodes: unknown) =>
  parseNodeCatalogResponse({ statusCode: 200, data: { catalogHash: 'a'.repeat(64), nodes } });
const catalog = toWorkflowNodeCatalog(remote(rawCatalog).nodes);
const definition = catalog.find((node) => node.type === 'flow.save_report')!;
const graph = workflowDocumentSchema.parse(fixture.editorGraph);
const report = graph.nodes.find((node) => node.id === 'report')!;

describe('T49 catalog and delivered contract', () => {
  it('loads a real mixed catalog, rejects wrong paths, and derives isolated typed inputs', () => {
    for (const type of [
      'flow.save_report',
      'flow.switch',
      'android.tap',
      'android.find_item',
      'network.http.request',
    ])
      expect(catalog.find((node) => node.type === type)).toBeTruthy();
    expect(catalog.find((node) => node.type === 'flow.switch')?.switch).toBeTruthy();
    const bad = structuredClone(fixture.definition);
    bad.inputSchema.dynamicInputs.reportValue.valueTypeFrom = 'other';
    expect(() => remote([...rawCatalog.filter((n) => n.type !== bad.type), bad])).toThrow();
    const inputs = bindingInputsFor(definition, report.config);
    expect(inputs.value4).toMatchObject({ valueSchema: { type: 'number' }, acceptInteger: true });
    inputs.value1!.bindingKinds.LITERAL!.fields.push('leaked');
    expect(JSON.stringify(bindingInputsFor(definition, report.config))).not.toContain('leaked');
    expect(definition.outputSchema?.properties).toEqual({});
    expect(defaultNodeValuesFor(definition)).toEqual(newSaveReportValues());
  });
  it('matches all Backend source vectors, Unicode names and known-size boundaries', () => {
    for (const test of fixture.cases) {
      const changed = structuredClone(graph);
      if ('nodeOverrides' in test) {
        for (const [id, override] of Object.entries(test.nodeOverrides ?? {}))
          Object.assign(
            changed.nodes.find((node) => node.id === id)!,
            override,
          );
      }
      if ('extraReport' in test && test.extraReport) {
        changed.nodes.splice(-1, 0, structuredClone(test.extraReport) as WorkflowNode);
        changed.edges.find((edge) => edge.sourceNodeId === 'report')!.targetNodeId =
          test.extraReport.id;
        changed.edges.push({
          id: 'report-end',
          sourceNodeId: test.extraReport.id,
          sourcePort: 'success',
          targetNodeId: 'end',
        });
      }
      expect(
        validateWorkflow(
          changed,
          catalog,
          [],
          'inputSchema' in test ? test.inputSchema! : fixture.inputSchema,
        ).length === 0,
        test.name,
      ).toBe(test.valid);
    }
    for (const test of fixture.nameCases) {
      const config = {
        fields: [
          {
            name: JSON.parse(test.valueJson).repeat('repeat' in test ? test.repeat : 1),
            type: 'string',
            inputKey: 'value1',
          },
        ],
      };
      expect(saveReportConfigSchema.safeParse(config).success, test.name).toBe(test.valid);
    }
    for (const test of fixture.sizeCases) {
      const config = { fields: [{ name: test.fieldName, type: 'string', inputKey: 'value1' }] };
      const bindings = { value1: { kind: 'LITERAL', value: test.character.repeat(test.count) } };
      expect(
        validateSaveReportConfiguration(config, bindings, definition.saveReport!.bindingKinds)
          .length === 0,
        test.name,
      ).toBe(test.valid);
    }
  });
});

describe('T49 draft and workflow rules', () => {
  it('preserves loaded keys and values, rejects unsafe scalars and keeps mismatch repair saveable', () => {
    const draft = createNodeConfigurationDraft(report, 0, definition);
    expect(draft.bindings).toEqual(report.bindings);
    const fields = reportRowsSchema.parse(draft.config).fields;
    expect(nextReportInputKey(fields)).toBe('value6');
    fields[0]!.name = 'Renamed';
    fields.reverse();
    draft.config = { fields };
    const command = {
      type: 'node.commitConfiguration' as const,
      payload: configurationCommitPayload(draft, definition),
    };
    const changed = applyWorkflowCommand(graph, command, catalog);
    expect(changed.nodes.find((node) => node.id === report.id)?.bindings).toEqual(report.bindings);
    for (const value of [
      null,
      {},
      [],
      '\ud800',
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      const node = {
        ...report,
        bindings: { ...report.bindings, value1: { kind: 'LITERAL', value } },
      };
      expect(
        validateNodeConfigurationDraft(
          createNodeConfigurationDraft(node, 0, definition),
          definition,
        ).length,
      ).toBeGreaterThan(0);
    }
    const second = { ...report, id: 'report2', config: { fields } };
    const withSecond = { ...graph, nodes: [...graph.nodes, second] };
    expect(validateWorkflow(withSecond, catalog, [], fixture.inputSchema)).toContainEqual(
      expect.objectContaining({ nodeId: 'report2', propertyPath: 'config.fields' }),
    );
    expect(() =>
      applyWorkflowCommand(
        withSecond,
        { ...command, payload: { ...command.payload, nodeId: 'report2' } },
        catalog,
      ),
    ).not.toThrow();
    expect(
      reportColumns({ fields: [{ name: '__proto__', type: 'string', inputKey: 'value1' }] }),
    ).toEqual([{ name: '__proto__', type: 'string' }]);
  });
  it('offers integer workflow/output sources only to report Number inputs, and no report outputs', () => {
    const input = bindingInputsFor(definition, report.config).value4!;
    expect(nodeOutputOptions(graph, report.id, input, catalog)).toContainEqual({
      nodeId: 'delay',
      nodeLabel: 'Delay',
      field: 'durationMs',
    });
    const schema = {
      type: 'object',
      properties: { count: { type: 'integer' }, optional: { type: 'integer' } },
      required: ['count'],
      additionalProperties: false,
    };
    expect(compatibleWorkflowInputNames(schema, input)).toEqual(['count']);
    expect(compatibleWorkflowInputNames(schema, { ...input, acceptInteger: false })).toEqual([]);
    expect(
      nodeOutputOptions(graph, 'end', input, catalog).some((option) => option.nodeId === report.id),
    ).toBe(false);
    const bypass = {
      ...graph,
      edges: [
        ...graph.edges,
        { id: 'bypass', sourceNodeId: 'start', sourcePort: 'success', targetNodeId: report.id },
      ],
    };
    expect(nodeOutputOptions(bypass, report.id, input, catalog)).toEqual([]);
    const api = workflowDocumentSchema
      .parse({
        ...http.editorGraph,
        nodes: http.editorGraph.nodes.map((node) => ({ ...node, editor: { x: 0, y: 0 } })),
      })
      .nodes.find((node) => node.type === 'network.http.request')!;
    api.config.responseFields = [
      { name: 'staticId', pointer: '/id', type: 'string', required: true },
    ];
    const chain = {
      ...graph,
      nodes: graph.nodes.map((node) => (node.id === 'delay' ? api : node)),
      edges: graph.edges.map((edge) => ({
        ...edge,
        sourceNodeId: edge.sourceNodeId === 'delay' ? api.id : edge.sourceNodeId,
        targetNodeId: edge.targetNodeId === 'delay' ? api.id : edge.targetNodeId,
      })),
    };
    expect(
      nodeOutputOptions(
        chain,
        report.id,
        bindingInputsFor(definition, report.config).value1!,
        catalog,
      ),
    ).toContainEqual({ nodeId: api.id, nodeLabel: 'Call API', field: 'staticId' });
  });
});

describe('T49 persistence and real serialization', () => {
  it('checks the actual type/handler pair before forwarding Validate or Compile', async () => {
    const client = {
      validate: vi.fn().mockResolvedValue({ status: 'VALID' }),
      compile: vi.fn().mockResolvedValue({ validation: { status: 'VALID' } }),
    };
    let handler = 'unsupported';
    const manager = {
      withReadyRuntime: async (callback: (client: unknown, info: unknown) => unknown) =>
        callback(client, {
          runtimeVersion: '0.4.0',
          supportedNodes: graph.nodes.map(({ type }) => ({
            type,
            runtimeHandler: type === 'flow.save_report' ? handler : type,
          })),
        }),
    } as unknown as RuntimeProcessManager;
    const operations = createRuntimeServices(manager);
    const input = {
      ...example,
      projectId: 'project',
      sourceRevision: 1,
      workflowPath: DEFAULT_WORKFLOW_PATH,
    };
    await expect(operations.validate(input.editorGraph)).rejects.toMatchObject({
      code: 'RUNTIME_INCOMPATIBLE',
    });
    await expect(operations.compile(input)).rejects.toMatchObject({ code: 'RUNTIME_INCOMPATIBLE' });
    expect(client.validate).not.toHaveBeenCalled();
    expect(client.compile).not.toHaveBeenCalled();
    handler = 'flow.save_report';
    await operations.compile(input);
    expect(client.compile).toHaveBeenCalledWith({
      editorGraph: input.editorGraph,
      inputSchema: input.inputSchema,
    });
  });
  it('round-trips confirmed fields through SQLite reopen and the Cloud serializer', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'a2matex-t49-'));
    const filePath = path.join(directory, 'studio.sqlite3');
    let db = openStudioDatabase({ filePath });
    try {
      const memory = await new InMemoryProjectRepository().create({ name: 'Report' });
      const repo = new SqliteLocalProjectRepository(db.connection);
      const saved = await repo.create({
        accountScope: 't49',
        localId: memory.localId,
        document: { ...memory.document, workflows: { [DEFAULT_WORKFLOW_PATH]: graph } },
      });
      await repo.save({
        accountScope: 't49',
        localId: saved.localId,
        expectedLocalRevision: saved.draftState.localRevision,
        document: saved.document,
        inputSchema: fixture.inputSchema,
      });
      db.close();
      db = openStudioDatabase({ filePath });
      const reopened = (await new SqliteLocalProjectRepository(db.connection).findById(
        't49',
        saved.localId,
      ))!;
      expect(createCloudDraftPayload(reopened).editorGraph).toEqual(toRuntimeEditorGraph(graph));
      expect(reopened.draftState.inputSchema).toEqual(fixture.inputSchema);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it('commits once with undo/redo and preserves configuration through project reload', async () => {
    vi.useFakeTimers();
    const repo = new InMemoryProjectRepository();
    const created = await repo.create({ name: 'Report undo' });
    const saved = await repo.save({
      localId: created.localId,
      expectedLocalRevision: 0,
      document: { ...created.document, workflows: { [DEFAULT_WORKFLOW_PATH]: graph } },
      inputSchema: fixture.inputSchema,
    });
    const store = createProjectStore(repo);
    try {
      await store.getState().open(saved.localId);
      const draft = createNodeConfigurationDraft(
        report,
        saved.draftState.localRevision,
        definition,
      );
      draft.config = { fields: [...reportRowsSchema.parse(draft.config).fields].reverse() };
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
      store.getState().undo();
      expect(
        store
          .getState()
          .session!.snapshot.document.workflows[DEFAULT_WORKFLOW_PATH]!.nodes.find(
            (node) => node.id === report.id,
          )?.config,
      ).toEqual(report.config);
      store.getState().redo();
      expect(await store.getState().flushLocalSave()).toBe(true);
      const reopened = await repo.open(saved.localId);
      expect(
        reopened.document.workflows[DEFAULT_WORKFLOW_PATH]!.nodes.find(
          (node) => node.id === report.id,
        )?.config,
      ).toEqual(draft.config);
      expect(workflowDocumentSchema.parse(example.editorGraph)).toEqual(example.editorGraph);
    } finally {
      store.getState().discard();
      vi.useRealTimers();
    }
  });
});
