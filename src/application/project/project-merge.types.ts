import type {
  WorkflowAuthoringPayload,
  WorkflowMergeConflict,
  WorkflowMergeDecision,
  WorkflowMergeDiagnostic,
} from '@domain/project/workflow-merge.types';

export type ProjectMergeSessionStatus =
  'open' | 'ready' | 'saved-local' | 'syncing' | 'stale' | 'completed' | 'cancelled';

export interface ProjectMergeMetadata {
  description: string | null;
  name: string;
}

export interface ProjectMergeSession {
  autoMergedChangeCount: number;
  baseContentHash: string | null;
  baseMetadata: ProjectMergeMetadata | null;
  basePayload: WorkflowAuthoringPayload | null;
  baseRemoteVersion: number | null;
  conflicts: WorkflowMergeConflict[];
  createdAt: string;
  decisions: Readonly<Record<string, WorkflowMergeDecision>>;
  diagnostics: WorkflowMergeDiagnostic[];
  id: string;
  localId: string;
  localMetadata: ProjectMergeMetadata;
  localPayload: WorkflowAuthoringPayload;
  localRevision: number;
  mergedMetadata: ProjectMergeMetadata;
  mergedPayload: WorkflowAuthoringPayload;
  remoteContentHash: string;
  remoteMetadata: ProjectMergeMetadata;
  remotePayload: WorkflowAuthoringPayload;
  remoteProjectId: string;
  remoteVersion: number;
  savedLocalRevision: number | null;
  savedMetadataRevision: number | null;
  status: ProjectMergeSessionStatus;
  unresolvedConflictCount: number;
  updatedAt: string;
  valid: boolean;
}

export type ProjectMergeSessionSummary = Pick<
  ProjectMergeSession,
  | 'autoMergedChangeCount'
  | 'baseRemoteVersion'
  | 'createdAt'
  | 'id'
  | 'localId'
  | 'localRevision'
  | 'remoteProjectId'
  | 'remoteVersion'
  | 'savedLocalRevision'
  | 'savedMetadataRevision'
  | 'status'
  | 'unresolvedConflictCount'
  | 'updatedAt'
  | 'valid'
>;

export interface ProjectMergeRepository {
  cancel(accountScope: string, sessionId: string, updatedAt: string): Promise<void>;
  cleanupTerminal(accountScope: string, updatedBefore: string): Promise<number>;
  findActiveByLocalId(accountScope: string, localId: string): Promise<ProjectMergeSession | null>;
  findById(accountScope: string, sessionId: string): Promise<ProjectMergeSession | null>;
  save(accountScope: string, session: ProjectMergeSession): Promise<ProjectMergeSession>;
  update(accountScope: string, session: ProjectMergeSession): Promise<ProjectMergeSession>;
}

export interface ResolveProjectMergeInput {
  conflictId: string;
  decision: WorkflowMergeDecision | null;
  sessionId: string;
}

export interface ProjectMergeClient {
  cancelMerge(sessionId: string): Promise<void>;
  getActiveMerge(localId: string): Promise<ProjectMergeSessionSummary | null>;
  getMerge(sessionId: string): Promise<ProjectMergeSession>;
  resolveMerge(input: ResolveProjectMergeInput): Promise<ProjectMergeSession>;
  saveMergedLocally(sessionId: string): Promise<ProjectMergeSession>;
  syncMerged(sessionId: string): Promise<ProjectMergeSession>;
}

export function summarizeProjectMergeSession(
  session: ProjectMergeSession,
): ProjectMergeSessionSummary {
  return {
    autoMergedChangeCount: session.autoMergedChangeCount,
    baseRemoteVersion: session.baseRemoteVersion,
    createdAt: session.createdAt,
    id: session.id,
    localId: session.localId,
    localRevision: session.localRevision,
    remoteProjectId: session.remoteProjectId,
    remoteVersion: session.remoteVersion,
    savedLocalRevision: session.savedLocalRevision,
    savedMetadataRevision: session.savedMetadataRevision,
    status: session.status,
    unresolvedConflictCount: session.unresolvedConflictCount,
    updatedAt: session.updatedAt,
    valid: session.valid,
  };
}
