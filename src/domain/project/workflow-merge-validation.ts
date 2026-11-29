import { objectValueSchema } from '@domain/schema/object-value-schema';
import { workflowDocumentSchema } from '@domain/project/workflow-document-schema';
import type {
  WorkflowAuthoringPayload,
  WorkflowMergeDiagnostic,
} from '@domain/project/workflow-merge.types';

function pointer(parts: readonly (number | string)[]) {
  return `/${parts
    .map(String)
    .map((part) => part.replaceAll('~', '~0').replaceAll('/', '~1'))
    .join('/')}`;
}

export function validateWorkflowMergePayload(
  payload: WorkflowAuthoringPayload,
): WorkflowMergeDiagnostic[] {
  const diagnostics: WorkflowMergeDiagnostic[] = [];
  const workflow = workflowDocumentSchema.safeParse(payload.editorGraph);
  if (!workflow.success) {
    for (const issue of workflow.error.issues) {
      diagnostics.push({
        code: 'WORKFLOW_SCHEMA_INVALID',
        message: issue.message,
        path: pointer(['editorGraph', ...issue.path.map(String)]),
      });
    }
  } else {
    const nodeIds = new Set<string>();
    for (const [index, node] of workflow.data.nodes.entries()) {
      if (nodeIds.has(node.id)) {
        diagnostics.push({
          code: 'NODE_ID_DUPLICATE',
          message: `Node ID '${node.id}' is duplicated.`,
          path: pointer(['editorGraph', 'nodes', index, 'id']),
        });
      }
      nodeIds.add(node.id);
    }
    if (!nodeIds.has(workflow.data.entryNodeId)) {
      diagnostics.push({
        code: 'ENTRY_NODE_MISSING',
        message: `Entry node '${workflow.data.entryNodeId}' does not exist.`,
        path: '/editorGraph/entryNodeId',
      });
    }

    const edgeIds = new Set<string>();
    for (const [index, edge] of workflow.data.edges.entries()) {
      if (edgeIds.has(edge.id)) {
        diagnostics.push({
          code: 'EDGE_ID_DUPLICATE',
          message: `Edge ID '${edge.id}' is duplicated.`,
          path: pointer(['editorGraph', 'edges', index, 'id']),
        });
      }
      edgeIds.add(edge.id);
      if (!nodeIds.has(edge.sourceNodeId)) {
        diagnostics.push({
          code: 'EDGE_SOURCE_MISSING',
          message: `Edge '${edge.id}' references missing source node '${edge.sourceNodeId}'.`,
          path: pointer(['editorGraph', 'edges', index, 'sourceNodeId']),
        });
      }
      if (!nodeIds.has(edge.targetNodeId)) {
        diagnostics.push({
          code: 'EDGE_TARGET_MISSING',
          message: `Edge '${edge.id}' references missing target node '${edge.targetNodeId}'.`,
          path: pointer(['editorGraph', 'edges', index, 'targetNodeId']),
        });
      }
    }
  }

  const inputSchema = objectValueSchema.safeParse(payload.inputSchema);
  if (!inputSchema.success) {
    for (const issue of inputSchema.error.issues) {
      diagnostics.push({
        code: 'INPUT_SCHEMA_INVALID',
        message: issue.message,
        path: pointer(['inputSchema', ...issue.path.map(String)]),
      });
    }
  }
  return diagnostics.sort(
    (left, right) => left.path.localeCompare(right.path) || left.code.localeCompare(right.code),
  );
}
