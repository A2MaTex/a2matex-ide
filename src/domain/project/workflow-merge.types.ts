import type { JsonValue } from '@shared/types/json-value';

export type WorkflowMergeConflictKind =
  'both-modified' | 'delete-vs-modify' | 'entry-node' | 'id-collision' | 'integrity' | 'unbased';

export type WorkflowMergeEntityType = 'edge' | 'input' | 'metadata' | 'node' | 'workflow';

export interface WorkflowAuthoringPayload {
  editorGraph: { [key: string]: JsonValue };
  inputSchema: { [key: string]: JsonValue };
}

export type WorkflowMergeValue = { present: false } | { present: true; value: JsonValue };

export type WorkflowMergeDecision =
  { resolution: 'local' } | { resolution: 'remote' } | { resolution: 'custom'; value: JsonValue };

export interface WorkflowMergeConflict {
  base: WorkflowMergeValue;
  entityId: string;
  entityType: WorkflowMergeEntityType;
  id: string;
  kind: WorkflowMergeConflictKind;
  local: WorkflowMergeValue;
  path: string;
  remote: WorkflowMergeValue;
  resolution: WorkflowMergeDecision['resolution'] | null;
}

export type WorkflowMergeDiagnosticCode =
  | 'EDGE_ID_DUPLICATE'
  | 'EDGE_SOURCE_MISSING'
  | 'EDGE_TARGET_MISSING'
  | 'ENTRY_NODE_MISSING'
  | 'INPUT_SCHEMA_INVALID'
  | 'NODE_ID_DUPLICATE'
  | 'WORKFLOW_SCHEMA_INVALID';

export interface WorkflowMergeDiagnostic {
  code: WorkflowMergeDiagnosticCode;
  message: string;
  path: string;
}

export interface WorkflowMergeResult {
  autoMergedChangeCount: number;
  conflicts: WorkflowMergeConflict[];
  decisions: Readonly<Record<string, WorkflowMergeDecision>>;
  diagnostics: WorkflowMergeDiagnostic[];
  payload: WorkflowAuthoringPayload;
  ready: boolean;
  unresolvedConflictCount: number;
  valid: boolean;
}

export interface WorkflowMergeInput {
  base: WorkflowAuthoringPayload | null;
  decisions?: Readonly<Record<string, WorkflowMergeDecision>>;
  local: WorkflowAuthoringPayload;
  remote: WorkflowAuthoringPayload;
}
