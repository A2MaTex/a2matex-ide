import type { WorkflowDocument, WorkflowEdge, WorkflowNode } from '@domain/project/project';

export function terminalConnectionError(source: WorkflowNode, target: WorkflowNode) {
  if (target.type === 'flow.start') return 'Start cannot accept incoming connections';
  if (source.type === 'flow.end') return 'End cannot have outgoing connections';
  return undefined;
}

// Removing Switch vertices must leave a DAG. Missing endpoints and self-edges
// have independent diagnostics and never enter this adjacency index.
function filteredAdjacency(workflow: WorkflowDocument) {
  const nodes = new Map<string, WorkflowNode>();
  for (const node of workflow.nodes) {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  }
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const node of nodes.values()) {
    if (node.type !== 'flow.switch') outgoing.set(node.id, []);
  }
  for (const edge of workflow.edges) {
    if (edge.sourceNodeId !== edge.targetNodeId && outgoing.has(edge.targetNodeId)) {
      outgoing.get(edge.sourceNodeId)?.push(edge);
    }
  }
  return outgoing;
}

// Check only the candidate: incomplete or unrelated invalid components remain editable.
// Reconnect callers must exclude the original edge before invoking this function.
export function wouldCreateUncontrolledCycle(workflow: WorkflowDocument, edge: WorkflowEdge) {
  if (edge.sourceNodeId === edge.targetNodeId) return true;
  const outgoing = filteredAdjacency(workflow);
  if (!outgoing.has(edge.sourceNodeId) || !outgoing.has(edge.targetNodeId)) return false;
  const pending = [edge.targetNodeId];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === edge.sourceNodeId) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const next of outgoing.get(id) ?? []) pending.push(next.targetNodeId);
  }
  return false;
}

export function uncontrolledCycleEdges(workflow: WorkflowDocument): WorkflowEdge[] {
  const ids = new Set(workflow.nodes.map((node) => node.id));
  const findings = workflow.edges.filter(
    (edge) => edge.sourceNodeId === edge.targetNodeId && ids.has(edge.sourceNodeId),
  );
  const outgoing = filteredAdjacency(workflow);
  const state = new Map<string, 'visiting' | 'visited'>();
  for (const root of outgoing.keys()) {
    if (state.has(root)) continue;
    state.set(root, 'visiting');
    const stack = [{ id: root, next: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const edges = outgoing.get(frame.id)!;
      if (frame.next === edges.length) {
        state.set(frame.id, 'visited');
        stack.pop();
        continue;
      }
      const edge = edges[frame.next++];
      const target = edge.targetNodeId;
      if (state.get(target) === 'visiting') findings.push(edge);
      else if (!state.has(target)) {
        state.set(target, 'visiting');
        stack.push({ id: target, next: 0 });
      }
    }
  }
  return findings;
}
