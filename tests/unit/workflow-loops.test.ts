import { createElement, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { runtimeNodeAttemptPageSchema } from '@application/runtime/runtime.schema';
import type {
  RuntimeNodeAttempt,
  RuntimeObservationEnvelope,
  RuntimeRunSnapshot,
} from '@application/runtime/runtime.types';
import { RuntimeSseParser } from '@electron/main/runtime/events/runtime-sse-parser';
import { ProjectStoreContext } from '@presentation/features/project-session/project-store-context';
import { useRunOverlay } from '@presentation/features/test-run/run-overlay';
import { useTestRunExecution } from '@presentation/features/test-run/useTestRunExecution';
import type { StudioHostApi } from '@infrastructure/electron/studio-host-api';

import type { WorkflowDocument, WorkflowEdge, WorkflowNode } from '@domain/project/project';
import { createEmptyProjectDocument } from '@domain/project/project-factory';
import {
  decodeWorkflowDocument,
  encodeWorkflowDocument,
} from '@domain/project/workflow-persistence';
import { emptyObjectValueSchema } from '@domain/schema/object-value-schema';
import { nodeOutputOptions, producerDominatesConsumer } from '@domain/workflow/binding-options';
import type {
  BindingInputDefinition,
  NodeDefinition,
  PortDefinition,
} from '@domain/workflow/node-definition';
import { applyWorkflowCommand, assertValidConnection } from '@domain/workflow/workflow-commands';
import {
  uncontrolledCycleEdges,
  wouldCreateUncontrolledCycle,
} from '@domain/workflow/workflow-topology';
import { validateWorkflow } from '@domain/workflow/workflow-validator';
import {
  createCloudDraftPayload,
  cloudDraftAuthoringPayload,
} from '@application/project/cloud-project-document';
import type { ProjectRepository, ProjectSnapshot } from '@application/project/project-repository';
import { toRuntimeEditorGraph } from '@application/runtime/to-runtime-editor-graph';
import { workflowNodeSchema } from '@domain/project/workflow-document-schema';
import {
  configurationCommitPayload,
  createNodeConfigurationDraft,
  validateNodeConfigurationDraft,
} from '@domain/workflow/node-configuration-draft';
import { createProjectStore } from '@presentation/stores/project-store';

const rule = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const deviceId = '11111111-1111-4111-8111-111111111111';
const runId = '22222222-2222-4222-8222-222222222222';
const timestamp = '2026-12-02T00:00:00.000Z';

function runSnapshot(): RuntimeRunSnapshot {
  return {
    cursor: '1',
    runGroup: {
      id: runId,
      requestId: runId,
      status: 'RUNNING',
      createdAt: timestamp,
      finishedAt: null,
      summary: {
        total: 1,
        queued: 0,
        running: 1,
        paused: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
        interrupted: 0,
      },
    },
    deviceExecutions: [
      {
        id: deviceId,
        adbSerial: 'test-device',
        status: 'RUNNING',
        nextNodeId: 'start',
        createdAt: timestamp,
        startedAt: timestamp,
        finishedAt: null,
        terminalError: null,
      },
    ],
  };
}

function visit(sequence: number, nodeId = 'tap'): RuntimeNodeAttempt {
  return {
    id: `33333333-3333-4333-8333-${String(sequence).padStart(12, '0')}`,
    deviceExecutionId: deviceId,
    sequence,
    nodeId,
    attemptNumber: 1,
    status: 'SUCCEEDED',
    startedAt: timestamp,
    finishedAt: timestamp,
    output: {},
    error: null,
  };
}

function attemptPage(attempts: RuntimeNodeAttempt[], historyTruncated = false) {
  return runtimeNodeAttemptPageSchema.parse({
    attempts,
    nextAfterSequence: null,
    historyTruncated,
    firstRetainedSequence: attempts[0]?.sequence ?? null,
  });
}

describe('Runtime loop monitoring', () => {
  it('accepts retained history and repeated SSE visits while rejecting malformed metadata', () => {
    const visits = [visit(10), visit(11)];
    expect(attemptPage(visits, true).attempts).toHaveLength(2);
    expect(attemptPage([])).toMatchObject({ historyTruncated: false, firstRetainedSequence: null });
    expect(
      runtimeNodeAttemptPageSchema.safeParse({
        ...attemptPage(visits, true),
        historyTruncated: 'true',
      }).success,
    ).toBe(false);
    expect(
      runtimeNodeAttemptPageSchema.safeParse({
        ...attemptPage(visits, true),
        firstRetainedSequence: -1,
      }).success,
    ).toBe(false);
    const onEvent = vi.fn();
    const parser = new RuntimeSseParser({ onEvent, onHeartbeat: vi.fn() });
    for (const [index, attempt] of [visit(1, 'start'), ...visits].entries()) {
      const event = {
        cursor: String(index + 1),
        type: 'NODE_ATTEMPT_STATE_CHANGED',
        occurredAt: timestamp,
        runGroupId: runId,
        deviceExecutionId: deviceId,
        nodeAttemptId: attempt.id,
        nodeId: attempt.nodeId,
        payload: { status: 'SUCCEEDED', attemptNumber: 1, output: {} },
      };
      parser.push(
        new TextEncoder().encode(
          `id: ${event.cursor}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        ),
      );
    }
    expect(onEvent.mock.calls.map(([event]) => event.nodeId)).toEqual(['start', 'tap', 'tap']);
  });

  it('updates canvas steps during continuous events and preserves them after a refresh failure', async () => {
    vi.useFakeTimers();
    const initial = [visit(1, 'start'), visit(2, 'launch'), visit(3)];
    let fail = false;
    const getNodeAttempts = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (fail) return { ok: false as const, error: { code: 'RUNTIME_TIMEOUT' } };
      return { ok: true as const, value: attemptPage(initial) };
    });
    vi.stubGlobal('studioHost', { runtime: { getNodeAttempts } });
    const hook = renderHook(({ revision }) => useRunOverlay(runSnapshot(), revision, deviceId), {
      initialProps: { revision: 0 },
    });
    try {
      for (let revision = 1; revision <= 8; revision += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(50);
        });
        hook.rerender({ revision });
      }
      expect(hook.result.current?.statusFor('start')?.status).toBe('succeeded');
      expect(hook.result.current?.statusFor('launch')?.status).toBe('succeeded');
      expect(hook.result.current?.statusFor('tap')?.status).toBe('succeeded');
      fail = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(hook.result.current?.statusFor('tap')?.status).toBe('succeeded');
      const calls = getNodeAttempts.mock.calls.length;
      expect(calls).toBeLessThanOrEqual(3);
      hook.unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(getNodeAttempts).toHaveBeenCalledTimes(calls);
    } finally {
      hook.unmount();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('finishes progress pages under a busy SSE stream and exposes retention gaps', async () => {
    vi.useFakeTimers();
    const snapshot = runSnapshot();
    let notify: ((event: RuntimeObservationEnvelope) => void) | null = null;
    let revision = 0;
    const envelope = (): RuntimeObservationEnvelope => ({
      observationId: runId,
      version: revision + 1,
      view: {
        attemptsRevision: revision,
        cursor: String(revision + 1),
        error: null,
        health: 'live',
        liveAttempt: null,
        pendingRetry: null,
        selectedDeviceExecutionId: deviceId,
        snapshot,
        stale: false,
        controlState: {
          runGroupId: runId,
          action: null,
          phase: 'IDLE',
          lastError: null,
          resolution: null,
          sessionGeneration: 1,
          submissionVersion: 0,
        },
      },
    });
    let calls = 0;
    const getNodeAttempts = vi.fn(async () => {
      const sequence = ++calls;
      await new Promise((resolve) => setTimeout(resolve, 300));
      return {
        ok: true as const,
        value:
          sequence === 1
            ? attemptPage([visit(1, 'start'), visit(2, 'launch')])
            : attemptPage([visit(sequence + 2)], true),
      };
    });
    const runtime = {
      getActiveRun: async () => ({ ok: true, value: { found: true, snapshot } }),
      onRunPreparationChanged: () => () => {},
      onObservationChanged: (listener: typeof notify) => {
        notify = listener;
        return () => {};
      },
      observeRun: async () => ({
        ok: true,
        value: { observationId: runId, initialView: envelope() },
      }),
      ackObservation: async () => ({ ok: true, value: undefined }),
      stopObserving: async () => ({ ok: true, value: undefined }),
      getNodeAttempts,
    };
    vi.stubGlobal('studioHost', { runtime } as unknown as StudioHostApi);
    const store = createProjectStore({} as ProjectRepository);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ProjectStoreContext.Provider, { value: store }, children);
    const hook = renderHook(() => useTestRunExecution('test-project'), { wrapper });
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      for (revision = 1; revision <= 20; revision += 1) {
        await act(async () => {
          notify?.(envelope());
          await vi.advanceTimersByTimeAsync(50);
        });
        if (revision === 7) {
          expect(hook.result.current.state.attempts.map((attempt) => attempt.nodeId)).toEqual([
            'start',
            'launch',
          ]);
        }
      }
      expect(hook.result.current.state.attempts[0]?.nodeId).toBe('tap');
      expect(hook.result.current.state.attemptsHistoryTruncated).toBe(true);
      expect(hook.result.current.state.attemptsError).toBeNull();
      expect(getNodeAttempts.mock.calls.length).toBeLessThanOrEqual(4);
      const count = getNodeAttempts.mock.calls.length;
      hook.unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(getNodeAttempts).toHaveBeenCalledTimes(count);
    } finally {
      hook.unmount();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
const scalar: BindingInputDefinition = {
  name: 'value',
  required: true,
  bindingKinds: {
    LITERAL: { fields: ['value'], literalTypes: ['string', 'number', 'boolean'] },
    NODE_OUTPUT: { fields: ['nodeId', 'field'] },
    FLOW_VARIABLE: { fields: ['name'] },
  },
};
const port = (name: string, direction: 'input' | 'output'): PortDefinition => ({
  name,
  direction,
  label: name,
  kind: 'control',
  valueType: 'flow',
  cardinality: 'many',
  required: true,
});
const catalog: NodeDefinition[] = ['flow.start', 'flow.switch', 'flow.delay', 'flow.end'].map(
  (type) => ({
    type,
    version: 1,
    displayName: type,
    description: '',
    category: 'flow',
    icon: 'flow',
    properties: { type: 'object', properties: {} },
    configSchema: emptyObjectValueSchema(),
    requiredCapabilities: [],
    requiredPermissions: [],
    runtimeHandler: type,
    connectionInputs: type === 'flow.start' ? [] : [port('in', 'input')],
    connectionOutputs: type === 'flow.end' ? [] : [port('out', 'output')],
    outputPortKeys:
      type === 'flow.end'
        ? []
        : type === 'flow.switch'
          ? ['default', 'error']
          : ['success', 'error'],
    ...(type === 'flow.switch'
      ? {
          dynamicOutputPortKeysFromRules: true,
          bindingInputs: { value: scalar },
          switch: {
            minimumRules: 1,
            maximumRules: 32,
            operand: scalar,
            operators: [
              { value: 'IS_TRUE', operandCount: 0 as const, supportedTypes: ['boolean' as const] },
              { value: 'GT', operandCount: 1 as const, supportedTypes: ['number' as const] },
            ],
          },
        }
      : {}),
    ...(type === 'flow.delay'
      ? {
          bindingInputs: {
            durationMs: {
              name: 'durationMs',
              required: true,
              valueSchema: { type: 'integer' as const, minimum: 0, maximum: 300000 },
              bindingKinds: scalar.bindingKinds,
            },
          },
          outputSchema: {
            type: 'object' as const,
            properties: { durationMs: { type: 'integer' as const } },
            required: ['durationMs'],
            additionalProperties: false as const,
          },
        }
      : {}),
  }),
);

function node(id: string, type: string): WorkflowNode {
  return {
    id,
    type,
    config: type === 'flow.switch' ? { rules: [{ id: rule, operator: 'IS_TRUE' }] } : {},
    bindings:
      type === 'flow.switch'
        ? { value: { kind: 'LITERAL', value: true } }
        : type === 'flow.delay'
          ? { durationMs: { kind: 'LITERAL', value: 0 } }
          : {},
    editor: { x: 0, y: 0, name: id, description: 'Loop fixture' },
    errorPolicy: 'STOP',
  };
}
function edge(
  id: string,
  sourceNodeId: string,
  targetNodeId: string,
  sourcePort = 'success',
): WorkflowEdge {
  return { id, sourceNodeId, sourcePort, targetNodeId };
}
function workflow(bodyFirst = false): WorkflowDocument {
  return {
    schemaVersion: 1,
    entryNodeId: 'start',
    nodes: [
      node('start', 'flow.start'),
      node('switch', 'flow.switch'),
      node('body', 'flow.delay'),
      node('end', 'flow.end'),
    ],
    edges: [
      edge('entry', 'start', bodyFirst ? 'body' : 'switch'),
      edge('rule', 'switch', 'body', rule),
      edge('return', 'body', 'switch'),
      edge('default', 'switch', 'end', 'default'),
    ],
  };
}

describe('controlled workflow loops', () => {
  it('uses the same rule for preview/commit and accepts incomplete while/body-first graphs', () => {
    for (const first of [false, true]) {
      const complete = workflow(first);
      expect(validateWorkflow(complete, catalog)).toEqual([]);
      const pending = complete.edges[2];
      const before = { ...complete, edges: complete.edges.filter((e) => e.id !== pending.id) };
      expect(() => assertValidConnection(before, pending, catalog)).not.toThrow();
      const connected = applyWorkflowCommand(
        before,
        {
          type: 'edge.connect',
          payload: {
            edgeId: pending.id,
            source: { nodeId: pending.sourceNodeId, port: pending.sourcePort },
            target: { nodeId: pending.targetNodeId, port: 'in' },
          },
        },
        catalog,
      );
      expect(connected.edges).toContainEqual(pending);
      expect(uncontrolledCycleEdges(connected)).toEqual([]);
      expect(before.edges).not.toContainEqual(pending);
    }
    const graph = workflow();
    graph.nodes[2] = node('body', 'flow.switch');
    graph.edges[2].sourcePort = rule;
    graph.edges.push(edge('body-default', 'body', 'end', 'default'));
    expect(validateWorkflow(graph, catalog)).toEqual([]);
  });

  it('finds action-only subcycles even inside a Switch region or a disconnected component', () => {
    const graph = workflow();
    graph.nodes.push(node('other', 'flow.delay'));
    graph.edges.push(edge('body-other', 'body', 'other'), edge('other-body', 'other', 'body'));
    expect(uncontrolledCycleEdges(graph).map((e) => e.id)).toEqual(['other-body']);
    expect(
      wouldCreateUncontrolledCycle(
        { ...graph, edges: graph.edges.slice(0, -1) },
        graph.edges.at(-1)!,
      ),
    ).toBe(true);
    const issues = validateWorkflow(graph, catalog).filter((e) => e.code === 'GRAPH_CYCLE');
    expect(issues.map((e) => [e.nodeId, e.edgeId])).toEqual([['body', 'other-body']]);
    graph.edges = graph.edges.filter((e) => e.id !== 'body-other');
    graph.nodes.push(node('detached', 'flow.delay'));
    graph.edges.push(
      edge('other-detached', 'other', 'detached'),
      edge('detached-other', 'detached', 'other'),
    );
    expect(uncontrolledCycleEdges(graph).map((e) => e.id)).toEqual(['detached-other']);
    // An unrelated invalid component does not prevent repairing the main workflow.
    const candidate = edge('repair', 'body', 'end');
    expect(() => assertValidConnection(graph, candidate, catalog)).not.toThrow();
  });

  it('rejects self-edges, Start/End violations and occupied Switch ports', () => {
    const graph = workflow();
    graph.edges = graph.edges.filter((e) => e.id !== 'rule');
    const self = edge('self', 'switch', 'switch', rule);
    expect(() => assertValidConnection(graph, self, catalog)).toThrow('self-connections');
    const issues = validateWorkflow({ ...graph, edges: [...graph.edges, self] }, catalog).filter(
      (e) => e.code === 'GRAPH_CYCLE',
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].edgeId).toBe('self');
    expect(() => assertValidConnection(graph, edge('to-start', 'body', 'start'), catalog)).toThrow(
      'Start cannot',
    );
    expect(() => assertValidConnection(graph, edge('from-end', 'end', 'body'), catalog)).toThrow(
      'End cannot',
    );
    expect(() =>
      assertValidConnection(workflow(), edge('occupied', 'switch', 'end', rule), catalog),
    ).toThrow('one outgoing');
    expect(
      validateWorkflow(
        { ...graph, edges: graph.edges.filter((e) => e.id !== 'default') },
        catalog,
      ).some((e) => e.code === 'SWITCH_ROUTE_REQUIRED'),
    ).toBe(true);
  });

  it('reconnects without the old edge, retains its ID, and leaves rejected graphs unchanged', () => {
    const before = workflow();
    before.edges[2].targetNodeId = 'end';
    const snapshot = structuredClone(before);
    const reconnect = {
      type: 'edge.reconnect' as const,
      payload: {
        edgeId: 'return',
        source: { nodeId: 'body', port: 'success' },
        target: { nodeId: 'switch', port: 'in' },
      },
    };
    const after = applyWorkflowCommand(before, reconnect, catalog);
    expect(after.edges[2]).toEqual(edge('return', 'body', 'switch'));
    expect(before).toEqual(snapshot);
    expect(() =>
      applyWorkflowCommand(
        before,
        { ...reconnect, payload: { ...reconnect.payload, target: { nodeId: 'body', port: 'in' } } },
        catalog,
      ),
    ).toThrow('self-connections');
    expect(before).toEqual(snapshot);
  });

  it('keeps first-use output safety on cyclic paths', () => {
    for (const first of [false, true]) {
      const graph = workflow(first);
      graph.nodes[1].config.rules = [{ id: rule, operator: 'GT' }];
      graph.nodes[1].bindings = {
        value: { kind: 'NODE_OUTPUT', nodeId: 'body', field: 'durationMs' },
        [rule]: { kind: 'LITERAL', value: 0 },
      };
      expect(producerDominatesConsumer(graph, 'body', 'switch')).toBe(first);
      expect(nodeOutputOptions(graph, 'switch', scalar, catalog)).toHaveLength(first ? 1 : 0);
      expect(
        validateWorkflow(graph, catalog).some((e) => e.code === 'BINDING_SOURCE_INVALID'),
      ).toBe(!first);
    }
    expect(producerDominatesConsumer(workflow(), 'body', 'body')).toBe(false);
  });

  it('round-trips loop metadata and ports through persistence and Cloud/Runtime serializers', () => {
    const graph = workflow();
    graph.nodes[2].timeoutMs = 1234;
    graph.nodes[2].retryPolicy = { maxAttempts: 2, delayMs: 100 };
    const reopened = decodeWorkflowDocument(
      JSON.parse(JSON.stringify(encodeWorkflowDocument(graph))),
    );
    expect(reopened).toEqual(graph);
    const serialized = toRuntimeEditorGraph(reopened);
    expect(serialized.edges).toEqual(graph.edges);
    expect(
      cloudDraftAuthoringPayload({ editorGraph: serialized, inputSchema: {} }).editorGraph,
    ).toEqual(serialized);
  });

  it('preserves return edges through the real store undo/redo and save/reopen boundaries', async () => {
    vi.useFakeTimers();
    try {
      const document = createEmptyProjectDocument('11111111-1111-4111-8111-111111111111', 'Loop');
      const path = document.manifest.entryWorkflow;
      const graph = workflow();
      const pending = graph.edges.find((edge) => edge.id === 'return')!;
      graph.edges = graph.edges.filter((edge) => edge.id !== pending.id);
      document.workflows[path] = graph;
      let saved: ProjectSnapshot = {
        accountScope: 'test',
        localId: 'loop',
        remoteProjectId: null,
        createdAt: '2026-11-30T00:00:00Z',
        updatedAt: '2026-11-30T00:00:00Z',
        document,
        draftState: {
          localRevision: 0,
          sourceRevision: 0,
          metadataRevision: 0,
          syncStatus: 'local-only',
          inputSchema: {},
          runtimeIr: null,
          validationSummary: {},
          runtimeIrSourceRevision: null,
          runtimeIrWorkflowPath: null,
          validationSourceRevision: null,
          baseRemoteDescription: null,
          baseRemoteName: null,
          baseRemoteVersion: null,
          contentHash: null,
          lastSyncedLocalRevision: null,
          metadataSyncedRevision: null,
          observedRemoteVersion: null,
          remoteSavedAt: null,
          remoteCreatePending: false,
        },
      };
      const repository: ProjectRepository = {
        create: async () => saved,
        list: async () => [saved],
        open: async () => structuredClone(saved),
        importProject: async () => null,
        exportProject: async () => null,
        save: async (input) => {
          saved = {
            ...saved,
            document: structuredClone(input.document),
            draftState: { ...saved.draftState, localRevision: saved.draftState.localRevision + 1 },
          };
          return structuredClone(saved);
        },
      };
      const store = createProjectStore(repository);
      await store.getState().open(saved.localId);
      expect(
        store.getState().executeWorkflowCommand(
          path,
          {
            type: 'edge.connect',
            payload: {
              edgeId: pending.id,
              source: { nodeId: pending.sourceNodeId, port: pending.sourcePort },
              target: { nodeId: pending.targetNodeId, port: 'in' },
            },
          },
          catalog,
        ),
      ).toBe(true);
      const current = () => store.getState().session!.snapshot.document.workflows[path];
      expect(current().edges).toContainEqual(pending);
      store.getState().undo();
      expect(current().edges).not.toContainEqual(pending);
      store.getState().redo();
      expect(current().edges).toContainEqual(pending);
      const bodyDefinition = catalog.find((entry) => entry.type === 'flow.delay')!;
      const delayDraft = createNodeConfigurationDraft(
        current().nodes.find((entry) => entry.id === 'body')!,
        store.getState().session!.workingRevision,
        bodyDefinition,
      );
      const delayCommand = {
        type: 'node.commitConfiguration' as const,
        payload: configurationCommitPayload({ ...delayDraft, postDelayMs: 1000 }, bodyDefinition),
      };
      expect(
        store.getState().executeWorkflowCommand(
          path,
          {
            ...delayCommand,
            payload: { ...delayCommand.payload, baseRevision: delayDraft.baseRevision - 1 },
          },
          catalog,
        ),
      ).toBe(false);
      expect(store.getState().executeWorkflowCommand(path, delayCommand, catalog)).toBe(true);
      expect(current().nodes.find((entry) => entry.id === 'body')!.postDelayMs).toBe(1000);
      store.getState().undo();
      expect(current().nodes.find((entry) => entry.id === 'body')!.postDelayMs).toBeUndefined();
      store.getState().redo();
      expect(current().nodes.find((entry) => entry.id === 'body')!.postDelayMs).toBe(1000);
      expect(await store.getState().flushLocalSave()).toBe(true);
      const payload = createCloudDraftPayload(saved);
      expect(payload.editorGraph.edges).toEqual(current().edges);
      expect(payload.editorGraph.nodes).toEqual(toRuntimeEditorGraph(current()).nodes);
      expect(payload.editorGraph.nodes).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 'body', postDelayMs: 1000 })]),
      );
      await store.getState().close();
      await store.getState().open(saved.localId);
      expect(current().edges).toContainEqual(pending);
      expect(current().nodes.find((entry) => entry.id === 'body')!.postDelayMs).toBe(1000);
      store.getState().discard();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('node post-delay authoring', () => {
  const definition = catalog.find((entry) => entry.type === 'flow.delay')!;

  it('accepts optional bounded integers without coercion or default insertion', () => {
    const source = node('delay', 'flow.delay');
    expect(workflowNodeSchema.parse(source)).not.toHaveProperty('postDelayMs');
    for (const value of [0, 1, 1000, 300000]) {
      expect(workflowNodeSchema.parse({ ...source, postDelayMs: value }).postDelayMs).toBe(value);
      expect(
        validateNodeConfigurationDraft(
          { ...createNodeConfigurationDraft(source, 0, definition), postDelayMs: value },
          definition,
        ),
      ).toEqual([]);
    }
    for (const value of [null, '1000', true, -1, 1.5, 300001, Infinity, NaN]) {
      expect(workflowNodeSchema.safeParse({ ...source, postDelayMs: value }).success).toBe(false);
      expect(
        validateNodeConfigurationDraft(
          { ...createNodeConfigurationDraft(source, 0, definition), postDelayMs: value as number },
          definition,
        ),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'postDelayMs', storage: 'execution' }),
        ]),
      );
    }
  });

  it('commits, resets and duplicates delay without changing bindings or Switch branches', () => {
    const graph = workflow();
    const source = graph.nodes.find((entry) => entry.id === 'switch')!;
    const switchDefinition = catalog.find((entry) => entry.type === source.type)!;
    const catalogInputs = structuredClone(switchDefinition.bindingInputs);
    const draft = createNodeConfigurationDraft(source, 0, switchDefinition);
    const command = {
      type: 'node.commitConfiguration' as const,
      payload: configurationCommitPayload({ ...draft, postDelayMs: 1000 }, switchDefinition),
    };
    const updated = applyWorkflowCommand(graph, command, catalog);
    const updatedNode = updated.nodes.find((entry) => entry.id === source.id)!;
    expect(updatedNode).toEqual({ ...source, postDelayMs: 1000 });
    expect(updated.edges).toEqual(graph.edges);
    expect(source.postDelayMs).toBeUndefined();
    expect(createNodeConfigurationDraft(source, 0, switchDefinition)).toEqual(draft);
    for (const value of [-1, 0.5, 300001, null, '1000']) {
      expect(() =>
        applyWorkflowCommand(
          updated,
          { ...command, payload: { ...command.payload, postDelayMs: value as number } },
          catalog,
        ),
      ).toThrow('execution settings');
    }
    const duplicated = applyWorkflowCommand(
      updated,
      { type: 'node.duplicate', payload: { sourceNodeId: source.id, nodeId: 'copy' } },
      catalog,
    );
    const copy = duplicated.nodes.find((entry) => entry.id === 'copy')!;
    expect(copy.postDelayMs).toBe(1000);
    expect(copy.bindings).not.toBe(updatedNode.bindings);
    const reset = applyWorkflowCommand(
      updated,
      {
        ...command,
        payload: configurationCommitPayload({ ...draft, postDelayMs: 0 }, switchDefinition),
      },
      catalog,
    );
    expect(reset.nodes.find((entry) => entry.id === source.id)!.postDelayMs).toBeUndefined();
    expect(reset.edges).toEqual(graph.edges);
    const otherRule = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const other = {
      ...node('other-switch', 'flow.switch'),
      config: { rules: [{ id: otherRule, operator: 'GT' }] },
      bindings: {
        value: { kind: 'LITERAL', value: 2 },
        [otherRule]: { kind: 'LITERAL', value: 1 },
      },
    };
    applyWorkflowCommand(
      { ...graph, nodes: [...graph.nodes, other] },
      {
        type: 'node.commitConfiguration',
        payload: configurationCommitPayload(
          { ...createNodeConfigurationDraft(other, 0, switchDefinition), postDelayMs: 1000 },
          switchDefinition,
        ),
      },
      catalog,
    );
    expect(switchDefinition.bindingInputs).toEqual(catalogInputs);
    expect(createNodeConfigurationDraft(source, 0, switchDefinition).bindings).toEqual(
      source.bindings,
    );
  });

  it('round-trips the optional policy and omits zero at the shared Runtime boundary', () => {
    const graph = workflow();
    const original = JSON.stringify(graph);
    expect(toRuntimeEditorGraph(graph).nodes).toEqual(graph.nodes);
    expect(JSON.stringify(graph)).toBe(original);
    graph.nodes[1]!.postDelayMs = 1000;
    graph.nodes[2]!.postDelayMs = 0;
    const reopened = decodeWorkflowDocument(encodeWorkflowDocument(graph));
    expect(reopened).toEqual(graph);
    const encoded = toRuntimeEditorGraph(reopened);
    expect(encoded.nodes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'switch', postDelayMs: 1000 })]),
    );
    const body = (encoded.nodes as Array<Record<string, unknown>>).find(
      (entry) => entry.id === 'body',
    )!;
    expect(body).not.toHaveProperty('postDelayMs');
    expect(body.config).toEqual({});
    expect(body.bindings).toEqual(graph.nodes[2]!.bindings);
  });
});
