import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { useMemo } from 'react';

import type { ProjectMergeSession } from '@application/project/project-merge.types';
import type { WorkflowAuthoringPayload } from '@domain/project/workflow-merge.types';
import { NodeIcon } from '@presentation/features/workflow-editor/node-icons';

interface GraphEntity {
  [key: string]: unknown;
  id: string;
}

interface MergePreviewNodeData extends Record<string, unknown> {
  changed: boolean;
  icon: string;
  label: string;
  nodeType: string;
  resolved: boolean;
}

type MergePreviewNodeType = Node<MergePreviewNodeData, 'mergePreview'>;

function entities(value: unknown): GraphEntity[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is GraphEntity =>
      Boolean(item) && typeof item === 'object' && typeof Reflect.get(item, 'id') === 'string',
  );
}

function graphEntities(payload: WorkflowAuthoringPayload, key: 'edges' | 'nodes') {
  return entities(Reflect.get(payload.editorGraph, key));
}

function changedEntityIds(
  localPayload: WorkflowAuthoringPayload,
  remotePayload: WorkflowAuthoringPayload,
  key: 'edges' | 'nodes',
) {
  const local = new Map(graphEntities(localPayload, key).map((entity) => [entity.id, entity]));
  const remote = new Map(graphEntities(remotePayload, key).map((entity) => [entity.id, entity]));
  const ids = new Set([...local.keys(), ...remote.keys()]);
  return new Set(
    [...ids].filter((id) => JSON.stringify(local.get(id)) !== JSON.stringify(remote.get(id))),
  );
}

function iconForType(nodeType: string) {
  const value = nodeType.toLowerCase();
  if (value === 'flow.start' || value.endsWith('.start')) return 'play';
  if (value.includes('branch') || value.includes('condition')) return 'git-branch';
  if (value.includes('tap') || value.includes('click')) return 'mouse-pointer-click';
  if (value.includes('press') || value.includes('type') || value.includes('input'))
    return 'keyboard';
  if (value.includes('wait') || value.includes('delay')) return 'timer';
  if (value.includes('variable')) return 'variable';
  return 'workflow';
}

function MergePreviewNode({ data }: NodeProps<MergePreviewNodeType>) {
  return (
    <div
      className="merge-preview-node"
      data-category={data.nodeType.split('.')[0]}
      data-changed={data.changed}
      data-resolved={data.resolved}
      title={data.nodeType}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="pointer-events-none! size-1.5! border-0! bg-[var(--edge-default)]! opacity-70"
      />
      <span className="node-icon merge-preview-node-icon" aria-hidden="true">
        <NodeIcon icon={data.icon} />
      </span>
      <span className="min-w-0">
        <span className="merge-preview-node-label block">{data.label}</span>
        <span className="merge-preview-node-type block">{data.nodeType}</span>
      </span>
      <Handle
        type="source"
        position={Position.Right}
        className="pointer-events-none! size-1.5! border-0! bg-[var(--edge-default)]! opacity-70"
      />
    </div>
  );
}

const nodeTypes = { mergePreview: MergePreviewNode };

function graphModel(
  payload: WorkflowAuthoringPayload,
  session: ProjectMergeSession,
  changedNodeIds: ReadonlySet<string>,
  changedEdgeIds: ReadonlySet<string>,
): { edges: Edge[]; nodes: MergePreviewNodeType[] } {
  const nodeConflicts = new Map(
    session.conflicts
      .filter((conflict) => conflict.entityType === 'node')
      .map((conflict) => [conflict.entityId, conflict]),
  );
  const edgeConflicts = new Map(
    session.conflicts
      .filter((conflict) => conflict.entityType === 'edge')
      .map((conflict) => [conflict.entityId, conflict]),
  );
  const workflowConflict = session.conflicts.find((conflict) => conflict.entityType === 'workflow');
  const nodes: MergePreviewNodeType[] = graphEntities(payload, 'nodes').map((node, index) => {
    const editor = Reflect.get(node, 'editor');
    const x = editor && typeof editor === 'object' ? Reflect.get(editor, 'x') : undefined;
    const y = editor && typeof editor === 'object' ? Reflect.get(editor, 'y') : undefined;
    const rawType = Reflect.get(node, 'type');
    const nodeType = typeof rawType === 'string' ? rawType : 'workflow.node';
    const name = editor && typeof editor === 'object' ? Reflect.get(editor, 'name') : undefined;
    const conflict = nodeConflicts.get(node.id);
    return {
      id: node.id,
      type: 'mergePreview',
      position: {
        x: typeof x === 'number' ? x : (index % 4) * 220,
        y: typeof y === 'number' ? y : Math.floor(index / 4) * 130,
      },
      data: {
        changed: changedNodeIds.has(node.id),
        icon: iconForType(nodeType),
        label: typeof name === 'string' && name ? name : nodeType,
        nodeType,
        resolved: Boolean(conflict?.resolution ?? workflowConflict?.resolution),
      },
    };
  });
  const edges: Edge[] = graphEntities(payload, 'edges')
    .map((edge) => {
      const conflict = edgeConflicts.get(edge.id);
      const changed = changedEdgeIds.has(edge.id);
      const resolved = Boolean(conflict?.resolution ?? workflowConflict?.resolution);
      const stroke =
        resolved && changed ? 'var(--success)' : changed ? 'var(--warning)' : 'var(--edge-default)';
      return {
        id: edge.id,
        source: String(Reflect.get(edge, 'sourceNodeId') ?? ''),
        target: String(Reflect.get(edge, 'targetNodeId') ?? ''),
        className: 'merge-preview-edge',
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          height: 14,
          width: 14,
        },
        style: { stroke, strokeWidth: changed ? 1.8 : 1.35 },
      };
    })
    .filter((edge) => edge.source && edge.target);
  return { nodes, edges };
}

function GraphPanel({
  label,
  model,
  tone,
}: {
  label: string;
  model: { edges: Edge[]; nodes: MergePreviewNodeType[] };
  tone: 'cloud' | 'local';
}) {
  return (
    <section className="flex min-h-0 min-w-0 flex-col bg-editor-canvas">
      <header className="flex shrink-0 items-center justify-between border-b border-border bg-panel px-4 py-2.5">
        <h2 className="text-xs font-semibold text-foreground">
          <span
            className={`mr-2 inline-block size-2 rounded-full ${tone === 'local' ? 'bg-primary' : 'bg-success'}`}
          />
          {label}
        </h2>
        <span className="text-[10px] text-muted-foreground">
          {model.nodes.length} nodes · {model.edges.length} edges
        </span>
      </header>
      <div className="min-h-0 flex-1 bg-editor-canvas">
        <ReactFlow
          className="workflow-canvas merge-preview-canvas"
          nodes={model.nodes}
          edges={model.edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.18 }}
          minZoom={0.15}
          maxZoom={1.5}
          nodesConnectable={false}
          nodesDraggable={false}
          elementsSelectable={false}
          proOptions={{ hideAttribution: true }}
        >
          <Background color="var(--grid-dot)" gap={18} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </section>
  );
}

export function MergeGraphPreview({ session }: { session: ProjectMergeSession }) {
  const changedNodeIds = useMemo(
    () => changedEntityIds(session.localPayload, session.remotePayload, 'nodes'),
    [session.localPayload, session.remotePayload],
  );
  const changedEdgeIds = useMemo(
    () => changedEntityIds(session.localPayload, session.remotePayload, 'edges'),
    [session.localPayload, session.remotePayload],
  );
  const local = useMemo(
    () => graphModel(session.localPayload, session, changedNodeIds, changedEdgeIds),
    [changedEdgeIds, changedNodeIds, session],
  );
  const cloud = useMemo(
    () => graphModel(session.remotePayload, session, changedNodeIds, changedEdgeIds),
    [changedEdgeIds, changedNodeIds, session],
  );

  return (
    <div
      className="grid h-full min-h-96 grid-cols-2 divide-x divide-border max-lg:grid-cols-1 max-lg:grid-rows-2 max-lg:divide-x-0 max-lg:divide-y"
      aria-label="Side-by-side local and cloud graph previews"
    >
      <GraphPanel label={`Local revision ${session.localRevision}`} model={local} tone="local" />
      <GraphPanel label={`Cloud version ${session.remoteVersion}`} model={cloud} tone="cloud" />
    </div>
  );
}
