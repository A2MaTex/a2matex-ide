import type {
  LocalProjectRepository,
  LocalProjectSnapshot,
  ProjectCloudDraftBaseline,
} from '@application/project/local-project-repository';
import { LocalProjectPersistenceError } from '@application/project/local-project-repository';
import { CloudProjectError } from '@application/project/project-cloud.error';
import type {
  ProjectMergeMetadata,
  ProjectMergeRepository,
  ProjectMergeSession,
  ProjectMergeSessionSummary,
  ResolveProjectMergeInput,
} from '@application/project/project-merge.types';
import { summarizeProjectMergeSession } from '@application/project/project-merge.types';
import type {
  WorkflowAuthoringPayload,
  WorkflowMergeConflict,
  WorkflowMergeDecision,
  WorkflowMergeValue,
} from '@domain/project/workflow-merge.types';
import { mergeWorkflowAuthoringPayloads } from '@domain/project/workflow-three-way-merge';
import type { JsonValue } from '@shared/types/json-value';

export interface PrepareProjectMergeInput {
  accountScope: string;
  baseline: ProjectCloudDraftBaseline | null;
  local: LocalProjectSnapshot;
  localPayload: WorkflowAuthoringPayload;
  remoteContentHash: string;
  remoteMetadata: ProjectMergeMetadata;
  remotePayload: WorkflowAuthoringPayload;
  remoteProjectId: string;
  remoteVersion: number;
}

const TERMINAL_SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

function asValue(value: JsonValue): WorkflowMergeValue {
  return { present: true, value: structuredClone(value) };
}

function metadataConflictId(field: keyof ProjectMergeMetadata, kind: 'both-modified' | 'unbased') {
  return ['metadata', field, kind, `/metadata/${field}`].map(encodeURIComponent).join(':');
}

function resolveMetadataField(
  field: keyof ProjectMergeMetadata,
  base: ProjectMergeMetadata | null,
  local: ProjectMergeMetadata,
  remote: ProjectMergeMetadata,
  decisions: Readonly<Record<string, WorkflowMergeDecision>>,
  conflicts: WorkflowMergeConflict[],
) {
  const baseValue = base?.[field];
  const localValue = local[field];
  const remoteValue = remote[field];
  if (localValue === remoteValue) return localValue;
  if (base && localValue === baseValue) return remoteValue;
  if (base && remoteValue === baseValue) return localValue;
  const kind = base ? 'both-modified' : 'unbased';
  const id = metadataConflictId(field, kind);
  const decision = decisions[id];
  conflicts.push({
    base: base ? asValue(baseValue as JsonValue) : { present: false },
    entityId: field,
    entityType: 'metadata',
    id,
    kind,
    local: asValue(localValue as JsonValue),
    path: `/metadata/${field}`,
    remote: asValue(remoteValue as JsonValue),
    resolution: decision?.resolution ?? null,
  });
  if (!decision || decision.resolution === 'local') return localValue;
  if (decision.resolution === 'remote') return remoteValue;
  const custom = decision.value;
  if (field === 'name') {
    if (typeof custom !== 'string' || !custom.trim() || custom.length > 255) {
      throw new CloudProjectError(
        'CLOUD_INVALID_INPUT',
        'A custom merged project name must contain between 1 and 255 characters.',
        false,
      );
    }
    return custom;
  }
  if (custom !== null && typeof custom !== 'string') {
    throw new CloudProjectError(
      'CLOUD_INVALID_INPUT',
      'A custom merged project description must be text or null.',
      false,
    );
  }
  return custom;
}

function computeSession(
  source: Omit<
    ProjectMergeSession,
    | 'autoMergedChangeCount'
    | 'conflicts'
    | 'diagnostics'
    | 'mergedMetadata'
    | 'mergedPayload'
    | 'status'
    | 'unresolvedConflictCount'
    | 'valid'
  >,
): ProjectMergeSession {
  const workflow = mergeWorkflowAuthoringPayloads({
    base: source.basePayload,
    decisions: source.decisions,
    local: source.localPayload,
    remote: source.remotePayload,
  });
  const conflicts = [...workflow.conflicts];
  const mergedMetadata: ProjectMergeMetadata = {
    name: resolveMetadataField(
      'name',
      source.baseMetadata,
      source.localMetadata,
      source.remoteMetadata,
      source.decisions,
      conflicts,
    ) as string,
    description: resolveMetadataField(
      'description',
      source.baseMetadata,
      source.localMetadata,
      source.remoteMetadata,
      source.decisions,
      conflicts,
    ) as string | null,
  };
  const unresolvedConflictCount = conflicts.filter((item) => item.resolution === null).length;
  const valid = workflow.valid;
  return {
    ...source,
    autoMergedChangeCount: workflow.autoMergedChangeCount,
    conflicts,
    diagnostics: workflow.diagnostics,
    mergedMetadata,
    mergedPayload: workflow.payload,
    status: unresolvedConflictCount === 0 && valid ? 'ready' : 'open',
    unresolvedConflictCount,
    valid,
  };
}

export class ProjectMergeCoordinator {
  private readonly projects: LocalProjectRepository;
  private readonly sessions: ProjectMergeRepository;
  private readonly createId: () => string;
  private readonly now: () => string;

  constructor(
    projects: LocalProjectRepository,
    sessions: ProjectMergeRepository,
    createId: () => string = () => globalThis.crypto.randomUUID(),
    now: () => string = () => new Date().toISOString(),
  ) {
    this.projects = projects;
    this.sessions = sessions;
    this.createId = createId;
    this.now = now;
  }

  async prepare(input: PrepareProjectMergeInput): Promise<ProjectMergeSession> {
    const timestamp = this.now();
    const cutoff = new Date(Date.parse(timestamp) - TERMINAL_SESSION_RETENTION_MS).toISOString();
    await this.sessions.cleanupTerminal(input.accountScope, cutoff);
    const active = await this.sessions.findActiveByLocalId(input.accountScope, input.local.localId);
    if (
      active &&
      active.localRevision === input.local.draftState.localRevision &&
      active.remoteVersion === input.remoteVersion &&
      active.remoteContentHash === input.remoteContentHash
    ) {
      return active;
    }
    if (active) await this.sessions.cancel(input.accountScope, active.id, this.now());
    const baseMetadata =
      input.local.draftState.baseRemoteName === null
        ? null
        : {
            name: input.local.draftState.baseRemoteName,
            description: input.local.draftState.baseRemoteDescription,
          };
    return this.sessions.save(
      input.accountScope,
      computeSession({
        baseContentHash: input.baseline?.contentHash ?? null,
        baseMetadata,
        basePayload: input.baseline
          ? {
              editorGraph: input.baseline.editorGraph,
              inputSchema: input.baseline.inputSchema,
            }
          : null,
        baseRemoteVersion: input.baseline?.remoteVersion ?? null,
        createdAt: timestamp,
        decisions: {},
        id: this.createId(),
        localId: input.local.localId,
        localMetadata: {
          name: input.local.document.manifest.name,
          description: input.local.document.manifest.description ?? null,
        },
        localPayload: input.localPayload,
        localRevision: input.local.draftState.localRevision,
        remoteContentHash: input.remoteContentHash,
        remoteMetadata: input.remoteMetadata,
        remotePayload: input.remotePayload,
        remoteProjectId: input.remoteProjectId,
        remoteVersion: input.remoteVersion,
        savedLocalRevision: null,
        savedMetadataRevision: null,
        updatedAt: timestamp,
      }),
    );
  }

  async getActive(
    accountScope: string,
    localId: string,
  ): Promise<ProjectMergeSessionSummary | null> {
    const session = await this.sessions.findActiveByLocalId(accountScope, localId);
    return session ? summarizeProjectMergeSession(session) : null;
  }

  async get(accountScope: string, sessionId: string): Promise<ProjectMergeSession> {
    const session = await this.sessions.findById(accountScope, sessionId);
    if (!session) {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Merge session was not found.', false);
    }
    return session;
  }

  async resolve(
    accountScope: string,
    input: ResolveProjectMergeInput,
  ): Promise<ProjectMergeSession> {
    const current = await this.get(accountScope, input.sessionId);
    if (!['open', 'ready'].includes(current.status)) {
      throw new CloudProjectError(
        'CLOUD_LOCAL_CHANGES',
        'This merge session can no longer be edited.',
        false,
      );
    }
    if (!current.conflicts.some((item) => item.id === input.conflictId)) {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Merge conflict was not found.', false);
    }
    const decisions = { ...current.decisions };
    if (input.decision === null) delete decisions[input.conflictId];
    else decisions[input.conflictId] = structuredClone(input.decision);
    return this.sessions.update(
      accountScope,
      computeSession({
        baseContentHash: current.baseContentHash,
        baseMetadata: current.baseMetadata,
        basePayload: current.basePayload,
        baseRemoteVersion: current.baseRemoteVersion,
        createdAt: current.createdAt,
        decisions,
        id: current.id,
        localId: current.localId,
        localMetadata: current.localMetadata,
        localPayload: current.localPayload,
        localRevision: current.localRevision,
        remoteContentHash: current.remoteContentHash,
        remoteMetadata: current.remoteMetadata,
        remotePayload: current.remotePayload,
        remoteProjectId: current.remoteProjectId,
        remoteVersion: current.remoteVersion,
        savedLocalRevision: current.savedLocalRevision,
        savedMetadataRevision: current.savedMetadataRevision,
        updatedAt: this.now(),
      }),
    );
  }

  async saveLocal(accountScope: string, sessionId: string): Promise<ProjectMergeSession> {
    const session = await this.get(accountScope, sessionId);
    if (session.status !== 'ready' || session.unresolvedConflictCount > 0 || !session.valid) {
      throw new CloudProjectError(
        'CLOUD_INVALID_INPUT',
        'Resolve every conflict and validation error before saving the merge.',
        false,
      );
    }
    try {
      await this.projects.applyMergedProject({
        accountScope,
        expectedLocalRevision: session.localRevision,
        localId: session.localId,
        metadata: session.mergedMetadata,
        payload: session.mergedPayload,
        sessionId: session.id,
      });
    } catch (error) {
      if (
        error instanceof LocalProjectPersistenceError &&
        error.code === 'LOCAL_REVISION_CONFLICT'
      ) {
        await this.sessions.update(accountScope, {
          ...session,
          status: 'stale',
          updatedAt: this.now(),
        });
        throw new CloudProjectError(
          'CLOUD_LOCAL_CHANGES',
          'The local project changed while the merge was being reviewed.',
          false,
          undefined,
          { cause: error },
        );
      }
      throw error;
    }
    return this.get(accountScope, session.id);
  }

  async cancel(accountScope: string, sessionId: string): Promise<void> {
    await this.sessions.cancel(accountScope, sessionId, this.now());
  }

  async beginSync(accountScope: string, sessionId: string): Promise<ProjectMergeSession> {
    const session = await this.get(accountScope, sessionId);
    if (
      session.status !== 'saved-local' ||
      session.savedLocalRevision === null ||
      session.savedMetadataRevision === null
    ) {
      throw new CloudProjectError(
        'CLOUD_INVALID_INPUT',
        'Save the merged workflow locally before syncing it to cloud.',
        false,
      );
    }
    return this.sessions.update(accountScope, {
      ...session,
      status: 'syncing',
      updatedAt: this.now(),
    });
  }

  async markStale(accountScope: string, sessionId: string): Promise<ProjectMergeSession> {
    const session = await this.get(accountScope, sessionId);
    if (session.status === 'completed' || session.status === 'cancelled') return session;
    return this.sessions.update(accountScope, {
      ...session,
      status: 'stale',
      updatedAt: this.now(),
    });
  }

  async restoreSavedAfterSyncFailure(
    accountScope: string,
    sessionId: string,
  ): Promise<ProjectMergeSession> {
    const session = await this.get(accountScope, sessionId);
    if (session.status !== 'syncing') return session;
    return this.sessions.update(accountScope, {
      ...session,
      status: 'saved-local',
      updatedAt: this.now(),
    });
  }
}
