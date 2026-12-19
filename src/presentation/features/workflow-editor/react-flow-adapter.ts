import { isCallApiOrigin } from '@domain/workflow/call-api';
import { CallApiMethod } from '@domain/workflow/call-api.constants';
import { MarkerType, type Edge, type Node } from '@xyflow/react';

import type { WorkflowDocument, WorkflowEdge, WorkflowNode } from '@domain/project/project';
import {
  connectionInputsFor,
  connectionOutputsFor,
  logicalOutputPortsFor,
  logicalOutputPortsForNode,
  switchRules,
  type NodeDefinition,
  type PortDefinition,
} from '@domain/workflow/node-definition';
import type { WorkflowIssue } from '@domain/workflow/workflow-validator';
import type { WorkflowCommand } from '@domain/workflow/workflow-commands';
import { switchOperatorLabel } from '@presentation/features/workflow-editor/switch-presentation';

export interface AutomationNodeData extends Record<string, unknown> {
  displayName: string;
  labelMode: 'icon' | 'icon-and-name';
  icon: string;
  nodeType: string;
  category: string;
  requestSummary?: string;
  nodeVersion: number;
  connectionInputs: readonly PortDefinition[];
  connectionOutputs: readonly PortDefinition[];
  /** Output handle ids that already have an outgoing edge (no + stub is shown for them). */
  connectedOutputs: readonly string[];
  issueCount: number;
}

export type AutomationFlowNode = Node<AutomationNodeData, 'automation'>;

export function selectedEdgeFromOutput(
  workflow: WorkflowDocument,
  selectedEdgeId: string | null,
  sourceNodeId: string,
  sourcePort: string,
): WorkflowEdge | undefined {
  if (!selectedEdgeId) return undefined;
  return workflow.edges.find(
    (edge) =>
      edge.id === selectedEdgeId &&
      edge.sourceNodeId === sourceNodeId &&
      edge.sourcePort === sourcePort,
  );
}

type ConnectionCommand = Extract<WorkflowCommand, { type: 'edge.connect' | 'edge.reconnect' }>;

export function connectionCommandFor(
  workflow: WorkflowDocument,
  selectedEdgeId: string | null,
  newEdgeId: string,
  source: { nodeId: string; port: string },
  target: { nodeId: string; port: string },
): ConnectionCommand {
  const selectedSourceEdge = selectedEdgeFromOutput(
    workflow,
    selectedEdgeId,
    source.nodeId,
    source.port,
  );
  return selectedSourceEdge
    ? {
        type: 'edge.reconnect',
        payload: { edgeId: selectedSourceEdge.id, source, target },
      }
    : {
        type: 'edge.connect',
        payload: { edgeId: newEdgeId, source, target },
      };
}

export function connectionOutputHandlesFor(
  definition: NodeDefinition,
  node?: WorkflowNode,
): readonly PortDefinition[] {
  const structuralOutputs = connectionOutputsFor(definition);
  if (definition.type === 'flow.start' || definition.type === 'trigger.start') {
    return structuralOutputs;
  }
  const template = structuralOutputs[0];
  if (!template) return [];
  const switchLabels = new Map(
    switchRules(node?.config ?? {}).map((rule, index) => [
      rule.id,
      `Branch ${index + 1} · ${switchOperatorLabel(rule.operator)}`,
    ]),
  );
  const ports = node
    ? logicalOutputPortsForNode(definition, node)
    : logicalOutputPortsFor(definition);
  return ports.map((name) => ({
    ...template,
    name,
    label:
      name === 'success'
        ? 'Success'
        : name === 'error'
          ? 'Error'
          : name === 'default'
            ? 'Default'
            : (switchLabels.get(name) ?? name),
  }));
}

export function toReactFlowNodes(
  workflow: WorkflowDocument,
  selectedNodeId: string | null,
  issues: readonly WorkflowIssue[],
  catalog: readonly NodeDefinition[],
): AutomationFlowNode[] {
  return workflow.nodes.map((node) => {
    const definition = catalog.find((candidate) => candidate.type === node.type);
    const usesStructuralOutput =
      definition?.type === 'flow.start' || definition?.type === 'trigger.start';
    const connectedOutputs = workflow.edges
      .filter((edge) => edge.sourceNodeId === node.id)
      .map((edge) => (usesStructuralOutput ? 'out' : edge.sourcePort));
    return {
      id: node.id,
      type: 'automation',
      position: { x: node.editor.x, y: node.editor.y },
      selected: node.id === selectedNodeId,
      data: {
        displayName: node.editor.name?.trim() || definition?.displayName || node.type,
        labelMode: node.editor.labelMode ?? 'icon-and-name',
        icon: definition?.icon ?? 'workflow',
        nodeType: node.type,
        category: definition?.category ?? '',
        ...(node.type === 'network.http.request'
          ? {
              requestSummary: `${CallApiMethod.includes(node.config.method as (typeof CallApiMethod)[number]) ? node.config.method : 'Request'} · ${typeof node.config.origin === 'string' && isCallApiOrigin(node.config.origin) ? node.config.origin : 'Configure server'}`,
            }
          : {}),
        nodeVersion: definition?.version ?? 1,
        connectionInputs: definition ? connectionInputsFor(definition) : [],
        connectionOutputs: definition ? connectionOutputHandlesFor(definition, node) : [],
        connectedOutputs,
        issueCount: issues.filter((entry) => entry.nodeId === node.id).length,
      },
    };
  });
}

export function toReactFlowEdges(
  workflow: WorkflowDocument,
  catalog: readonly NodeDefinition[],
  selectedEdgeId?: string | null,
  reconnectingEdgeId?: string | null,
): Edge[] {
  const nodes = new Map(workflow.nodes.map((node) => [node.id, node]));
  return workflow.edges.map((edge) => {
    const source = nodes.get(edge.sourceNodeId);
    const definition = source
      ? catalog.find((candidate) => candidate.type === source.type)
      : undefined;
    const usesStructuralOutput =
      definition?.type === 'flow.start' || definition?.type === 'trigger.start';
    const stroke =
      edge.sourcePort === 'error'
        ? 'var(--edge-error, #ef4444)'
        : edge.sourcePort === 'success'
          ? 'var(--edge-default, #8ca6c4)'
          : 'var(--primary)';
    return {
      id: edge.id,
      source: edge.sourceNodeId,
      sourceHandle: usesStructuralOutput ? 'out' : edge.sourcePort,
      target: edge.targetNodeId,
      targetHandle: 'in',
      selected: edge.id === selectedEdgeId,
      reconnectable: true,
      interactionWidth: 24,
      type: 'workflow',
      animated: edge.id !== reconnectingEdgeId,
      className: 'workflow-edge',
      ariaLabel: `Connection from ${edge.sourceNodeId} to ${edge.targetNodeId}`,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: stroke,
        width: 18,
        height: 18,
      },
      zIndex: edge.id === selectedEdgeId ? 1 : 0,
      style: {
        stroke,
        strokeWidth: edge.id === selectedEdgeId ? 2.5 : 1.5,
        opacity: edge.id === reconnectingEdgeId ? 0 : 1,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      },
    };
  });
}

export function applyReactFlowPositions(
  workflow: WorkflowDocument,
  nodes: readonly Pick<AutomationFlowNode, 'id' | 'position'>[],
): WorkflowDocument {
  const positions = new Map(nodes.map((node) => [node.id, node.position]));
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) => ({
      ...node,
      editor: { ...node.editor, ...(positions.get(node.id) ?? {}) },
    })),
  };
}
