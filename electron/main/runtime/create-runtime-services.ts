import {
  SET_VARIABLE_MIN_RUNTIME_VERSION,
  SET_VARIABLE_TYPE,
} from '@domain/workflow/set-variable.constants';
import { RuntimeError } from '@application/runtime/runtime.error';
import type {
  RuntimeCompilationInput,
  RuntimeOperations,
} from '@application/runtime/runtime.types';
import type { JsonValue } from '@shared/types/json-value';
import { RuntimeObservationManager } from '@electron/main/runtime/events/runtime-observation-manager';
import { RuntimeControlManager } from '@electron/main/runtime/control/runtime-control-manager';
import { RuntimeHttpClient } from '@electron/main/runtime/http/runtime-http-client';
import { RuntimeProcessManager } from '@electron/main/runtime/process/runtime-process-manager';

function graphNodeTypes(editorGraph: Record<string, JsonValue>) {
  if (!Array.isArray(editorGraph.nodes)) return [];
  return editorGraph.nodes.flatMap((node) => {
    if (!node || Array.isArray(node) || typeof node !== 'object') return [];
    return typeof node.type === 'string' ? [node.type] : [];
  });
}

function assertSupportedNodes(editorGraph: Record<string, JsonValue>, supportedTypes: Set<string>) {
  const unsupported = [
    ...new Set(graphNodeTypes(editorGraph).filter((type) => !supportedTypes.has(type))),
  ];
  if (unsupported.length > 0) {
    throw new RuntimeError(
      'RUNTIME_INCOMPATIBLE',
      `The local Runtime does not support: ${unsupported.join(', ')}. Update the bundled Runtime and restart Studio.`,
      false,
    );
  }
}

function assertVariableOperationsVersion(
  editorGraph: Record<string, JsonValue>,
  runtimeVersion: string,
) {
  const hasOperation =
    Array.isArray(editorGraph.nodes) &&
    editorGraph.nodes.some(
      (node) =>
        node &&
        !Array.isArray(node) &&
        typeof node === 'object' &&
        node.type === SET_VARIABLE_TYPE &&
        node.config &&
        !Array.isArray(node.config) &&
        typeof node.config === 'object' &&
        Object.hasOwn(node.config, 'operation'),
    );
  if (!hasOperation) return;
  const actual = runtimeVersion.split('.').map(Number);
  const required = SET_VARIABLE_MIN_RUNTIME_VERSION.split('.').map(Number);
  const difference = actual.findIndex((part, index) => part !== required[index]);
  if (
    actual.length !== required.length ||
    actual.some((part) => !Number.isSafeInteger(part) || part < 0) ||
    (difference >= 0 && actual[difference]! < required[difference]!)
  ) {
    throw new RuntimeError(
      'RUNTIME_INCOMPATIBLE',
      `Set Variable operations require Runtime ${SET_VARIABLE_MIN_RUNTIME_VERSION} or newer. Update the bundled Runtime and restart Studio.`,
      false,
    );
  }
}

export function createRuntimeServices(manager: RuntimeProcessManager): RuntimeOperations {
  const controls = new RuntimeControlManager(manager);
  const observations = new RuntimeObservationManager(manager, controls);
  return {
    reports: (query, signal) =>
      manager.withReadyRuntime(async (client) => {
        if (signal.aborted)
          throw new RuntimeError(
            'RUNTIME_REQUEST_CANCELLED',
            'The report read was cancelled.',
            false,
          );
        return client.reports(query, signal);
      }),
    activeRun: () => manager.withReadyRuntime((client) => client.activeRun()),
    artifactPreview: async (artifactId, signal) => {
      const acquired = await manager.acquireReadySession();
      const result = await new RuntimeHttpClient(acquired.session).artifactPreview(
        artifactId,
        signal,
      );
      manager.assertWorkGeneration(acquired.workGeneration);
      return result;
    },
    ackObservation: (observationId, version) => observations.ack(observationId, version),
    checkRunControl: (runGroupId) => controls.check(runGroupId),
    getStatus: () => manager.getStatus(),
    onStatusChanged: (listener) => manager.onStatusChanged(listener),
    observeRun: (runGroupId, listener, afterCursor) =>
      observations.observe(runGroupId, listener, afterCursor),
    shutdown: () => {
      manager.suppressAutomaticWork();
      controls.sessionEnded();
      observations.stopAll();
      return manager.shutdown();
    },
    suppressAutomaticWork: (lock) => manager.suppressAutomaticWork(lock),
    resumeAutomaticWork: () => manager.resumeAutomaticWork(),
    hasUnresolvedControl: () => controls.hasUnresolved(),
    validate: (editorGraph) =>
      manager.withReadyRuntime((client, info) => {
        assertSupportedNodes(
          editorGraph,
          new Set(
            info.supportedNodes
              .filter(
                (node) =>
                  !['network.http.request', 'flow.save_report', SET_VARIABLE_TYPE].includes(
                    node.type,
                  ) || node.runtimeHandler === node.type,
              )
              .map((node) => node.type),
          ),
        );
        assertVariableOperationsVersion(editorGraph, info.runtimeVersion);
        return client.validate(editorGraph);
      }),
    compile: (input: RuntimeCompilationInput) =>
      manager.withReadyRuntime((client, info) => {
        assertSupportedNodes(
          input.editorGraph,
          new Set(
            info.supportedNodes
              .filter(
                (node) =>
                  !['network.http.request', 'flow.save_report', SET_VARIABLE_TYPE].includes(
                    node.type,
                  ) || node.runtimeHandler === node.type,
              )
              .map((node) => node.type),
          ),
        );
        assertVariableOperationsVersion(input.editorGraph, info.runtimeVersion);
        return client.compile({ editorGraph: input.editorGraph, inputSchema: input.inputSchema });
      }),
    listDevices: () => manager.withReadyRuntime((client) => client.listDevices(false)),
    nodeAttempts: (deviceExecutionId, afterSequence, limit) =>
      manager.withReadyRuntime((client) =>
        client.nodeAttempts(deviceExecutionId, afterSequence, limit),
      ),
    refreshDevices: () => manager.withReadyRuntime((client) => client.listDevices(true)),
    runById: (runGroupId) => manager.withReadyRuntime((client) => client.runById(runGroupId)),
    selectObservedDevice: (observationId, deviceExecutionId) =>
      observations.selectDevice(observationId, deviceExecutionId),
    startRun: (input) =>
      manager.withReadyRuntime(async (client, _info, generation) => {
        const result = await client.startRun(input);
        if (result.disposition === 'CREATED')
          observations.rememberAdmission(result.snapshot, generation);
        return result;
      }),
    submitRunAction: (runGroupId, action) => controls.submit(runGroupId, action),
    stopObserving: (observationId) => observations.stop(observationId),
  };
}
