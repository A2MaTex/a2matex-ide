import type { MainAuthSession } from '@application/auth/auth-session';
import type {
  CloudProjectCacheRepository,
  LocalProjectRepository,
  LocalProjectSnapshot,
  LocalProjectSyncStatus,
} from '@application/project/local-project-repository';
import { LocalProjectPersistenceError } from '@application/project/local-project-repository';
import { CloudProjectError } from '@application/project/project-cloud.error';
import { ProjectMergeCoordinator } from '@application/project/project-merge';
import type {
  ProjectMergeSession,
  ProjectMergeSessionSummary,
  ResolveProjectMergeInput,
} from '@application/project/project-merge.types';
import { summarizeProjectMergeSession } from '@application/project/project-merge.types';
import type {
  CloudProject,
  CloudProjectDraft,
  CloudProjectGateway,
  CloudProjectIndex,
  ProjectCloudClient,
  ProjectCloudEvent,
  SyncProjectResult,
  UpdateCloudProjectInput,
} from '@application/project/project-cloud.types';
import {
  CloudProjectDocumentError,
  authoringPayloadsEqual,
  cloudDraftAuthoringPayload,
  createCloudDraftPayload,
  decodeCloudProject,
  draftMatchesPayload,
} from '@application/project/cloud-project-document';
import { normalizeCloudProjectName } from '@domain/project/project-name';
import type { JsonValue } from '@shared/types/json-value';

export { CloudProjectError } from '@application/project/project-cloud.error';
export type { CloudProjectErrorCode } from '@application/project/project-cloud.error';
export type {
  CloudDraftAcknowledgement,
  CloudProject,
  CloudProjectDraft,
  CloudProjectDraftPayload,
  CloudProjectGateway,
  CloudProjectIndex,
  CloudProjectPage,
  CloudProjectStatus,
  JsonObject,
  ProjectCloudClient,
  ProjectCloudEvent,
  SyncProjectResult,
  UpdateCloudProjectInput,
} from '@application/project/project-cloud.types';

interface ProjectCloudServiceOptions {
  createId?: () => string;
  now?: () => string;
  onEvent?: (event: ProjectCloudEvent) => void;
  pageSize?: number;
  mergeCoordinator?: ProjectMergeCoordinator;
}

export { createCloudDraftPayload } from '@application/project/cloud-project-document';

function cloudProjectFromCache(payload: JsonValue): CloudProject | null {
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') return null;
  const candidate = payload as Record<string, JsonValue>;
  if (
    typeof candidate.id !== 'string' ||
    typeof candidate.publisherAccountId !== 'string' ||
    typeof candidate.name !== 'string' ||
    (candidate.description !== null && typeof candidate.description !== 'string') ||
    (candidate.status !== 'ACTIVE' && candidate.status !== 'ARCHIVED') ||
    typeof candidate.createdAt !== 'string' ||
    (candidate.updatedAt !== null && typeof candidate.updatedAt !== 'string')
  ) {
    return null;
  }
  return candidate as unknown as CloudProject;
}

function requireProjectId(value: string) {
  const projectId = value.trim();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId)
  ) {
    throw new CloudProjectError('CLOUD_INVALID_INPUT', 'A valid project ID is required.', false);
  }
  return projectId;
}

function metadataOf(snapshot: LocalProjectSnapshot) {
  return {
    name: snapshot.document.manifest.name,
    description: snapshot.document.manifest.description?.trim() || null,
  };
}

function metadataEqual(
  project: CloudProject,
  metadata: { description: string | null; name: string },
) {
  return project.name === metadata.name && project.description === metadata.description;
}

export class ProjectCloudService implements ProjectCloudClient {
  private readonly gateway: CloudProjectGateway;
  private readonly cache: CloudProjectCacheRepository;
  private readonly projects: LocalProjectRepository;
  private readonly auth: MainAuthSession;
  private readonly accountScope: () => Promise<string>;
  private readonly createId: () => string;
  private readonly now: () => string;
  private readonly onEvent?: (event: ProjectCloudEvent) => void;
  private readonly pageSize: number;
  private readonly merges?: ProjectMergeCoordinator;
  private readonly syncs = new Map<string, Promise<SyncProjectResult>>();
  private readonly refreshes = new Map<string, Promise<CloudProjectIndex>>();

  constructor(
    gateway: CloudProjectGateway,
    cache: CloudProjectCacheRepository,
    projects: LocalProjectRepository,
    auth: MainAuthSession,
    accountScope: () => Promise<string>,
    options: ProjectCloudServiceOptions = {},
  ) {
    this.gateway = gateway;
    this.cache = cache;
    this.projects = projects;
    this.auth = auth;
    this.accountScope = accountScope;
    this.createId = options.createId ?? (() => globalThis.crypto.randomUUID());
    this.now = options.now ?? (() => new Date().toISOString());
    this.onEvent = options.onEvent;
    this.pageSize = options.pageSize ?? 100;
    this.merges = options.mergeCoordinator;
  }

  async load(): Promise<CloudProjectIndex> {
    const scope = await this.accountScope();
    const [cached, state] = await Promise.all([this.cache.list(scope), this.cache.state(scope)]);
    return {
      projects: cached.map((item) => cloudProjectFromCache(item.payload)).filter(Boolean),
      refreshedAt: state?.refreshedAt ?? null,
      source: 'cache',
      warning: null,
    } as CloudProjectIndex;
  }

  async refresh(): Promise<CloudProjectIndex> {
    try {
      return await this.refreshStrict();
    } catch (error) {
      const cached = await this.load();
      if (cached.projects.length === 0) throw error;
      return { ...cached, warning: messageOf(error) };
    }
  }

  async getDetail(projectId: string) {
    return this.withToken((token) => this.gateway.get(token, requireProjectId(projectId)));
  }

  async open(projectId: string): Promise<LocalProjectSnapshot> {
    const remoteProjectId = requireProjectId(projectId);
    const scope = await this.accountScope();
    const existing = await this.projects.findByRemoteId(scope, remoteProjectId);
    if (existing) return existing;

    const [project, remoteState] = await this.withToken((token) =>
      Promise.all([
        this.gateway.get(token, remoteProjectId),
        this.gateway.getDraft(token, remoteProjectId),
      ]),
    );
    const localId = this.createId();
    const decoded = decodeCloudProjectSafely(project, remoteState.draft, localId);
    const snapshot = await this.projects.materializeCloudProject({
      accountScope: scope,
      localId,
      remoteProjectId,
      document: decoded.document,
      artifacts: decoded.artifacts,
      baseRemoteName: project.name,
      baseRemoteDescription: project.description,
      remoteVersion: remoteState.draft?.version ?? null,
      contentHash: remoteState.draft?.contentHash ?? null,
      remoteSavedAt: remoteState.draft?.savedAt ?? null,
      acceptedPayload: remoteState.draft ? cloudDraftAuthoringPayload(remoteState.draft) : null,
    });
    this.emit({
      event: 'cloud_open',
      localId: snapshot.localId,
      localRevision: snapshot.draftState.localRevision,
      remoteProjectId,
      ...(remoteState.draft ? { remoteVersion: remoteState.draft.version } : {}),
      status: snapshot.draftState.syncStatus,
    });
    return snapshot;
  }

  async updateFromCloud(localId: string): Promise<LocalProjectSnapshot> {
    const id = localId.trim();
    if (!id) {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Local project ID is required.', false);
    }
    const scope = await this.accountScope();
    const current = await this.projects.findById(scope, id);
    if (!current?.remoteProjectId) {
      throw new CloudProjectError(
        'CLOUD_INVALID_INPUT',
        'The local project is not bound to a cloud project.',
        false,
      );
    }
    const clean =
      current.draftState.localRevision === current.draftState.lastSyncedLocalRevision &&
      current.draftState.metadataRevision === current.draftState.metadataSyncedRevision;
    if (!clean || current.draftState.syncStatus !== 'remote-ahead') {
      throw new CloudProjectError(
        'CLOUD_LOCAL_CHANGES',
        'Update from cloud is only available for a clean local project that is remote-ahead.',
        false,
      );
    }

    const remoteProjectId = current.remoteProjectId;
    const [project, remoteState] = await this.withToken((token) =>
      Promise.all([
        this.gateway.get(token, remoteProjectId),
        this.gateway.getDraft(token, remoteProjectId),
      ]),
    );
    if (!remoteState.draft) {
      throw new CloudProjectError(
        'CLOUD_INVALID_RESPONSE',
        'The cloud draft no longer exists; the local project was not changed.',
        false,
      );
    }
    const decoded = decodeCloudProjectSafely(project, remoteState.draft, id);
    try {
      const snapshot = await this.projects.replaceFromCloud({
        accountScope: scope,
        localId: id,
        remoteProjectId,
        expectedLocalRevision: current.draftState.localRevision,
        document: decoded.document,
        artifacts: decoded.artifacts,
        baseRemoteName: project.name,
        baseRemoteDescription: project.description,
        remoteVersion: remoteState.draft.version,
        contentHash: remoteState.draft.contentHash,
        remoteSavedAt: remoteState.draft.savedAt,
        acceptedPayload: cloudDraftAuthoringPayload(remoteState.draft),
      });
      this.emit({
        event: 'cloud_update',
        localId: id,
        localRevision: snapshot.draftState.localRevision,
        remoteProjectId,
        remoteVersion: remoteState.draft.version,
        status: snapshot.draftState.syncStatus,
      });
      return snapshot;
    } catch (error) {
      if (
        error instanceof LocalProjectPersistenceError &&
        error.code === 'LOCAL_REVISION_CONFLICT'
      ) {
        throw new CloudProjectError(
          'CLOUD_LOCAL_CHANGES',
          'Local changes were saved while the cloud draft was loading; nothing was replaced.',
          false,
          undefined,
          { cause: error },
        );
      }
      throw error;
    }
  }

  async update(projectId: string, input: UpdateCloudProjectInput, localId?: string) {
    const id = requireProjectId(projectId);
    if (input.name === undefined && input.description === undefined) {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Name or description is required.', false);
    }
    const name = input.name?.trim();
    const description = input.description?.trim() || null;
    if (name !== undefined && (!name || name.length > 255)) {
      throw new CloudProjectError(
        'CLOUD_INVALID_INPUT',
        'Project name must contain between 1 and 255 characters.',
        false,
      );
    }
    if (description && description.length > 4_000) {
      throw new CloudProjectError(
        'CLOUD_INVALID_INPUT',
        'Project description must not exceed 4,000 characters.',
        false,
      );
    }
    await this.withToken((token) =>
      this.gateway.update(token, id, {
        ...(name !== undefined ? { name } : {}),
        ...(input.description !== undefined ? { description } : {}),
      }),
    );
    const detail = await this.getDetail(id);
    if (localId) {
      const scope = await this.accountScope();
      const snapshot = await this.projects.findById(scope, localId);
      if (!snapshot || snapshot.remoteProjectId !== id) {
        throw new CloudProjectError(
          'CLOUD_INVALID_INPUT',
          'The local project binding does not match this cloud project.',
          false,
        );
      }
      await this.projects.acknowledgeMetadata({
        accountScope: scope,
        description: detail.description,
        localId,
        name: detail.name,
        revision: snapshot.draftState.metadataRevision,
      });
    }
    await this.refreshStrict();
    return detail;
  }

  async archive(projectId: string) {
    const id = requireProjectId(projectId);
    await this.withToken((token) => this.gateway.archive(token, id));
    const detail = await this.getDetail(id);
    await this.refreshStrict();
    return detail;
  }

  async sync(localId: string): Promise<SyncProjectResult> {
    const id = localId.trim();
    if (!id) {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Local project ID is required.', false);
    }
    const scope = await this.accountScope();
    const syncKey = `${scope}\u0000${id}`;
    const current = this.syncs.get(syncKey);
    if (current) return current;
    const attemptId = this.createId();
    this.emit({ event: 'sync_started', attemptId, localId: id });
    const sync = this.runSync(scope, id)
      .then((result) => {
        const snapshot = result.kind === 'merge-required' ? null : result.snapshot;
        this.emit({
          event: 'sync_completed',
          attemptId,
          localId: id,
          ...(snapshot ? { localRevision: snapshot.draftState.localRevision } : {}),
          ...(snapshot?.remoteProjectId ? { remoteProjectId: snapshot.remoteProjectId } : {}),
          ...(snapshot === null || snapshot.draftState.observedRemoteVersion === null
            ? {}
            : { remoteVersion: snapshot.draftState.observedRemoteVersion }),
          ...(snapshot ? { status: snapshot.draftState.syncStatus } : { status: 'conflict' }),
        });
        return result;
      })
      .catch((error) => {
        this.emit({
          event: 'sync_failed',
          attemptId,
          localId: id,
          ...(error instanceof CloudProjectError ? { errorCode: error.code } : {}),
        });
        throw error;
      })
      .finally(() => this.syncs.delete(syncKey));
    this.syncs.set(syncKey, sync);
    return sync;
  }

  async getActiveMerge(localId: string): Promise<ProjectMergeSessionSummary | null> {
    return this.requireMergeCoordinator().getActive(await this.accountScope(), localId);
  }

  async getMerge(sessionId: string): Promise<ProjectMergeSession> {
    return this.requireMergeCoordinator().get(await this.accountScope(), sessionId);
  }

  async resolveMerge(input: ResolveProjectMergeInput): Promise<ProjectMergeSession> {
    return this.requireMergeCoordinator().resolve(await this.accountScope(), input);
  }

  async saveMergedLocally(sessionId: string): Promise<ProjectMergeSession> {
    const session = await this.requireMergeCoordinator().saveLocal(
      await this.accountScope(),
      sessionId,
    );
    this.emit({
      event: 'merge_saved_local',
      localId: session.localId,
      ...(session.savedLocalRevision === null ? {} : { localRevision: session.savedLocalRevision }),
      remoteProjectId: session.remoteProjectId,
      remoteVersion: session.remoteVersion,
      status: 'local-ahead',
    });
    return session;
  }

  async cancelMerge(sessionId: string): Promise<void> {
    await this.requireMergeCoordinator().cancel(await this.accountScope(), sessionId);
  }

  async syncMerged(sessionId: string): Promise<ProjectMergeSession> {
    const scope = await this.accountScope();
    const coordinator = this.requireMergeCoordinator();
    const session = await coordinator.beginSync(scope, sessionId);
    try {
      const [remoteProject, remoteState] = await this.withToken((token) =>
        Promise.all([
          this.gateway.get(token, session.remoteProjectId),
          this.gateway.getDraft(token, session.remoteProjectId),
        ]),
      );
      if (remoteProject.status === 'ARCHIVED' || remoteState.projectStatus === 'ARCHIVED') {
        await coordinator.markStale(scope, session.id);
        throw new CloudProjectError(
          'CLOUD_PROJECT_ARCHIVED',
          'The cloud project was archived while this merge was open.',
          false,
        );
      }
      const remoteDraft = remoteState.draft;
      if (!remoteDraft) {
        await coordinator.markStale(scope, session.id);
        throw new CloudProjectError(
          'CLOUD_DRAFT_VERSION_CONFLICT',
          'The reviewed cloud draft no longer exists. Rebase the merge before syncing.',
          false,
        );
      }
      const remotePayload = cloudDraftAuthoringPayload(remoteDraft);
      const draftAlreadyAccepted = authoringPayloadsEqual(remotePayload, session.mergedPayload);
      const metadataAlreadyAccepted = metadataEqual(remoteProject, session.mergedMetadata);

      if (draftAlreadyAccepted && metadataAlreadyAccepted) {
        await this.projects.completeMergedSync({
          acceptedMetadata: session.mergedMetadata,
          acceptedPayload: session.mergedPayload,
          accountScope: scope,
          contentHash: remoteDraft.contentHash,
          localId: session.localId,
          remoteSavedAt: remoteDraft.savedAt,
          remoteVersion: remoteDraft.version,
          sessionId: session.id,
        });
        this.emit({
          event: 'merge_completed',
          localId: session.localId,
          ...(session.savedLocalRevision === null
            ? {}
            : { localRevision: session.savedLocalRevision }),
          remoteProjectId: session.remoteProjectId,
          remoteVersion: remoteDraft.version,
          status: 'synced',
        });
        return coordinator.get(scope, session.id);
      }

      const draftStillReviewed =
        remoteDraft.version === session.remoteVersion &&
        remoteDraft.contentHash === session.remoteContentHash;
      const metadataStillReviewed =
        metadataEqual(remoteProject, session.remoteMetadata) || metadataAlreadyAccepted;
      if (!draftStillReviewed || !metadataStillReviewed) {
        await coordinator.markStale(scope, session.id);
        throw new CloudProjectError(
          'CLOUD_DRAFT_VERSION_CONFLICT',
          'Cloud changed after this merge was reviewed. Rebase before syncing.',
          false,
          { currentVersion: remoteDraft.version },
        );
      }

      if (!metadataAlreadyAccepted) {
        await this.withToken((token) =>
          this.gateway.update(token, session.remoteProjectId, session.mergedMetadata),
        );
        const confirmedMetadata = await this.withToken((token) =>
          this.gateway.get(token, session.remoteProjectId),
        );
        if (!metadataEqual(confirmedMetadata, session.mergedMetadata)) {
          await coordinator.markStale(scope, session.id);
          throw new CloudProjectError(
            'CLOUD_DRAFT_VERSION_CONFLICT',
            'Cloud project details changed while the merge was syncing.',
            false,
          );
        }
      }

      const payload = {
        editorGraph: structuredClone(session.mergedPayload.editorGraph),
        expectedVersion: session.remoteVersion,
        inputSchema: structuredClone(session.mergedPayload.inputSchema),
        runtimeIr: null,
        validationSummary: {},
      };
      const acknowledgement = await this.withToken((token) =>
        this.gateway.putDraft(token, session.remoteProjectId, payload),
      );
      if (
        acknowledgement.version < session.remoteVersion ||
        acknowledgement.version > session.remoteVersion + 1
      ) {
        throw new CloudProjectError(
          'CLOUD_INVALID_RESPONSE',
          'The project service returned an invalid merged draft acknowledgement.',
          true,
        );
      }
      await this.projects.completeMergedSync({
        acceptedMetadata: session.mergedMetadata,
        acceptedPayload: session.mergedPayload,
        accountScope: scope,
        contentHash: acknowledgement.contentHash,
        localId: session.localId,
        remoteSavedAt: acknowledgement.savedAt,
        remoteVersion: acknowledgement.version,
        sessionId: session.id,
      });
      this.emit({
        event: 'merge_completed',
        localId: session.localId,
        ...(session.savedLocalRevision === null
          ? {}
          : { localRevision: session.savedLocalRevision }),
        remoteProjectId: session.remoteProjectId,
        remoteVersion: acknowledgement.version,
        status: 'synced',
      });
      return coordinator.get(scope, session.id);
    } catch (error) {
      if (error instanceof CloudProjectError && error.code === 'CLOUD_DRAFT_VERSION_CONFLICT') {
        await coordinator.markStale(scope, session.id);
      } else {
        await coordinator.restoreSavedAfterSyncFailure(scope, session.id);
      }
      const current = await coordinator.get(scope, session.id);
      if (current.status === 'stale') {
        this.emit({
          event: 'merge_stale',
          localId: session.localId,
          remoteProjectId: session.remoteProjectId,
          remoteVersion:
            error instanceof CloudProjectError
              ? (error.details?.currentVersion ?? session.remoteVersion)
              : session.remoteVersion,
          status: 'conflict',
        });
      }
      throw error;
    }
  }

  private async refreshStrict(): Promise<CloudProjectIndex> {
    const scope = await this.accountScope();
    const current = this.refreshes.get(scope);
    if (current) return current;
    const refresh = this.performRefresh(scope).finally(() => this.refreshes.delete(scope));
    this.refreshes.set(scope, refresh);
    return refresh;
  }

  private async performRefresh(scope: string): Promise<CloudProjectIndex> {
    const projects: CloudProject[] = [];
    let page = 1;
    while (true) {
      const result = await this.withToken((token) =>
        this.gateway.list(token, { page, limit: this.pageSize }),
      );
      projects.push(...result.items);
      if (page >= result.totalPages) break;
      page += 1;
    }

    const refreshedAt = this.now();
    await this.cache.replace(
      scope,
      projects.map((project) => ({
        description: project.description,
        name: project.name,
        normalizedName: normalizeCloudProjectName(project.name),
        payload: project as unknown as JsonValue,
        remoteProjectId: project.id,
        remoteUpdatedAt: project.updatedAt ?? project.createdAt,
        status: project.status,
      })),
      { completed: true, nextCursor: null, refreshedAt },
    );
    return { projects, refreshedAt, source: 'network', warning: null };
  }

  private async runSync(scope: string, localId: string): Promise<SyncProjectResult> {
    const snapshot = await this.projects.findById(scope, localId);
    if (!snapshot) {
      throw new CloudProjectError('CLOUD_INVALID_INPUT', 'Local project was not found.', false);
    }
    await this.projects.setSyncStatus(scope, localId, 'syncing');
    try {
      if (snapshot.draftState.baseRemoteVersion === null) {
        return { kind: 'synced', snapshot: await this.runFirstSync(scope, snapshot) };
      }
      return this.runRepeatedSync(scope, snapshot);
    } catch (error) {
      if (error instanceof CloudProjectError && error.code === 'CLOUD_NAME_CONFLICT') throw error;
      if (error instanceof CloudProjectError && error.code === 'CLOUD_DRAFT_VERSION_CONFLICT') {
        await this.projects.observeRemote(
          scope,
          localId,
          error.details?.currentVersion ?? snapshot.draftState.observedRemoteVersion,
          'conflict',
        );
        throw error;
      }
      const status: LocalProjectSyncStatus =
        error instanceof CloudProjectError &&
        ['CLOUD_NETWORK_UNAVAILABLE', 'CLOUD_TIMEOUT'].includes(error.code)
          ? 'offline'
          : 'error';
      await this.projects.setSyncStatus(scope, localId, status);
      throw error;
    }
  }

  private async runFirstSync(scope: string, snapshot: LocalProjectSnapshot) {
    const index = await this.refreshStrict();
    let remoteProjectId = snapshot.remoteProjectId;
    if (!remoteProjectId) {
      const duplicate = index.projects.find(
        (project) =>
          normalizeCloudProjectName(project.name) ===
          normalizeCloudProjectName(snapshot.document.manifest.name),
      );
      if (duplicate && !snapshot.draftState.remoteCreatePending) {
        await this.projects.setSyncStatus(scope, snapshot.localId, 'name-conflict');
        throw new CloudProjectError(
          'CLOUD_NAME_CONFLICT',
          'A cloud project already uses this name. Rename the local project before syncing.',
          false,
        );
      }

      await this.projects.beginRemoteCreate(scope, snapshot.localId);
      const created = await this.withToken((token) =>
        this.gateway.create(token, metadataOf(snapshot)),
      );
      remoteProjectId = created.id;
      await this.projects.bindRemoteProject(scope, snapshot.localId, remoteProjectId);
    }

    await this.withToken((token) =>
      this.gateway.update(token, remoteProjectId, metadataOf(snapshot)),
    );
    await this.projects.acknowledgeMetadata({
      accountScope: scope,
      localId: snapshot.localId,
      revision: snapshot.draftState.metadataRevision,
      ...metadataOf(snapshot),
    });

    await this.withToken((token) => this.gateway.getDraft(token, remoteProjectId));
    const payload = createCloudDraftPayload(snapshot);
    const acknowledgement = await this.withToken((token) =>
      this.gateway.putDraft(token, remoteProjectId, payload),
    );
    return this.projects.acknowledgeRemoteDraft({
      acceptedPayload: cloudDraftAuthoringPayload(payload),
      accountScope: scope,
      contentHash: acknowledgement.contentHash,
      localId: snapshot.localId,
      remoteSavedAt: acknowledgement.savedAt,
      remoteVersion: acknowledgement.version,
      syncedLocalRevision: snapshot.draftState.localRevision,
    });
  }

  private async runRepeatedSync(
    scope: string,
    snapshot: LocalProjectSnapshot,
  ): Promise<SyncProjectResult> {
    const remoteProjectId = snapshot.remoteProjectId;
    if (!remoteProjectId || !snapshot.draftState.contentHash) {
      throw new CloudProjectError(
        'CLOUD_INVALID_INPUT',
        'The local cloud baseline is incomplete.',
        false,
      );
    }

    const baseline = await this.projects.getCloudDraftBaseline(scope, snapshot.localId);
    const remoteProject = await this.withToken((token) => this.gateway.get(token, remoteProjectId));
    if (remoteProject.status === 'ARCHIVED') {
      throw new CloudProjectError(
        'CLOUD_PROJECT_ARCHIVED',
        'The cloud project is archived.',
        false,
      );
    }
    const remoteState = await this.withToken((token) =>
      this.gateway.getDraft(token, remoteProjectId),
    );
    if (remoteState.projectStatus === 'ARCHIVED') {
      throw new CloudProjectError(
        'CLOUD_PROJECT_ARCHIVED',
        'The cloud project is archived.',
        false,
      );
    }

    const remoteDraft = remoteState.draft;
    const remoteVersion = remoteDraft?.version ?? null;
    const metadata = metadataOf(snapshot);
    const metadataLocalAhead =
      snapshot.draftState.metadataRevision !== snapshot.draftState.metadataSyncedRevision;
    const metadataMatchesLocal = metadataEqual(remoteProject, metadata);
    const metadataBaselineKnown = snapshot.draftState.baseRemoteName !== null;
    const metadataChanged =
      metadataBaselineKnown &&
      (remoteProject.name !== snapshot.draftState.baseRemoteName ||
        remoteProject.description !== snapshot.draftState.baseRemoteDescription);
    const metadataUnresolved = metadataBaselineKnown
      ? metadataChanged && !metadataMatchesLocal
      : !metadataMatchesLocal;

    const draftRevisionLocalAhead =
      snapshot.draftState.localRevision !== snapshot.draftState.lastSyncedLocalRevision;
    const draftChanged =
      !remoteDraft ||
      remoteDraft.version !== snapshot.draftState.baseRemoteVersion ||
      remoteDraft.contentHash !== snapshot.draftState.contentHash;
    const draftMatchesLocal =
      remoteDraft !== null &&
      draftMatchesPayload(remoteDraft, createCloudDraftPayload(snapshot, remoteDraft.version));
    // Compilation artifacts are persisted without changing localRevision. When the remote draft is
    // still the acknowledged baseline, a payload mismatch therefore proves that local artifacts
    // changed and must be uploaded even though the document revision itself is unchanged.
    const draftArtifactLocalAhead = !draftChanged && !draftMatchesLocal;
    const draftLocalAhead = draftRevisionLocalAhead || draftArtifactLocalAhead;
    const draftUnresolved = draftChanged && !draftMatchesLocal;

    if (metadataUnresolved || draftUnresolved) {
      const conflict =
        (metadataUnresolved && metadataLocalAhead) || (draftUnresolved && draftLocalAhead);
      const observed = await this.projects.observeRemote(
        scope,
        snapshot.localId,
        remoteVersion,
        conflict ? 'conflict' : 'remote-ahead',
      );
      if (conflict && remoteDraft) {
        const session = await this.requireMergeCoordinator().prepare({
          accountScope: scope,
          baseline,
          local: snapshot,
          localPayload: cloudDraftAuthoringPayload(createCloudDraftPayload(snapshot)),
          remoteContentHash: remoteDraft.contentHash,
          remoteMetadata: { name: remoteProject.name, description: remoteProject.description },
          remotePayload: cloudDraftAuthoringPayload(remoteDraft),
          remoteProjectId,
          remoteVersion: remoteDraft.version,
        });
        this.emit({
          event: 'merge_required',
          localId: session.localId,
          localRevision: session.localRevision,
          remoteProjectId: session.remoteProjectId,
          remoteVersion: session.remoteVersion,
          status: 'conflict',
        });
        return { kind: 'merge-required', session: summarizeProjectMergeSession(session) };
      }
      return { kind: 'remote-ahead', snapshot: observed };
    }

    if (!metadataBaselineKnown || metadataChanged || metadataLocalAhead) {
      if (!metadataMatchesLocal) {
        await this.withToken((token) => this.gateway.update(token, remoteProjectId, metadata));
      }
      await this.projects.acknowledgeMetadata({
        accountScope: scope,
        localId: snapshot.localId,
        revision: snapshot.draftState.metadataRevision,
        ...metadata,
      });
    }

    if (draftChanged && draftMatchesLocal && remoteDraft) {
      return {
        kind: 'synced',
        snapshot: await this.projects.acknowledgeRemoteDraft({
          acceptedPayload: cloudDraftAuthoringPayload(remoteDraft),
          accountScope: scope,
          contentHash: remoteDraft.contentHash,
          localId: snapshot.localId,
          remoteSavedAt: remoteDraft.savedAt,
          remoteVersion: remoteDraft.version,
          syncedLocalRevision: snapshot.draftState.localRevision,
        }),
      };
    }

    if (!baseline && draftMatchesLocal && remoteDraft) {
      return {
        kind: 'synced',
        snapshot: await this.projects.acknowledgeRemoteDraft({
          acceptedPayload: cloudDraftAuthoringPayload(remoteDraft),
          accountScope: scope,
          contentHash: remoteDraft.contentHash,
          localId: snapshot.localId,
          remoteSavedAt: remoteDraft.savedAt,
          remoteVersion: remoteDraft.version,
          syncedLocalRevision: snapshot.draftState.localRevision,
        }),
      };
    }

    if (draftLocalAhead && remoteDraft) {
      const payload = createCloudDraftPayload(snapshot, remoteDraft.version);
      const acknowledgement = await this.withToken((token) =>
        this.gateway.putDraft(token, remoteProjectId, payload),
      );
      if (
        acknowledgement.version < remoteDraft.version ||
        acknowledgement.version > remoteDraft.version + 1
      ) {
        throw new CloudProjectError(
          'CLOUD_INVALID_RESPONSE',
          'The project service returned an invalid draft version acknowledgement.',
          true,
        );
      }
      return {
        kind: 'synced',
        snapshot: await this.projects.acknowledgeRemoteDraft({
          acceptedPayload: cloudDraftAuthoringPayload(payload),
          accountScope: scope,
          contentHash: acknowledgement.contentHash,
          localId: snapshot.localId,
          remoteSavedAt: acknowledgement.savedAt,
          remoteVersion: acknowledgement.version,
          syncedLocalRevision: snapshot.draftState.localRevision,
        }),
      };
    }

    return {
      kind: 'synced',
      snapshot: await this.projects.completeSyncCheck(
        scope,
        snapshot.localId,
        remoteDraft?.version ?? snapshot.draftState.baseRemoteVersion!,
      ),
    };
  }

  private requireMergeCoordinator() {
    if (!this.merges) {
      throw new CloudProjectError(
        'CLOUD_CONFIGURATION_ERROR',
        'Cloud merge coordination is not configured.',
        false,
      );
    }
    return this.merges;
  }

  private async withToken<T>(operation: (accessToken: string) => Promise<T>): Promise<T> {
    const accessToken = await this.auth.getValidAccessToken();
    if (!accessToken) {
      throw new CloudProjectError(
        'CLOUD_SESSION_EXPIRED',
        'Sign in before accessing cloud projects.',
        false,
      );
    }
    try {
      return await operation(accessToken);
    } catch (error) {
      if (!(error instanceof CloudProjectError) || error.code !== 'CLOUD_SESSION_EXPIRED') {
        throw error;
      }
      const refreshed = await this.auth.refreshAccessToken();
      if (!refreshed) throw error;
      try {
        return await operation(refreshed);
      } catch (retryError) {
        if (
          retryError instanceof CloudProjectError &&
          retryError.code === 'CLOUD_SESSION_EXPIRED'
        ) {
          await this.auth.invalidateSession().catch(() => undefined);
        }
        throw retryError;
      }
    }
  }

  private emit(event: ProjectCloudEvent) {
    try {
      this.onEvent?.(event);
    } catch {
      // Observability must never change sync behavior.
    }
  }
}

function decodeCloudProjectSafely(
  project: CloudProject,
  draft: CloudProjectDraft | null,
  localId: string,
) {
  try {
    return decodeCloudProject(project, draft, localId);
  } catch (error) {
    if (!(error instanceof CloudProjectDocumentError)) throw error;
    throw new CloudProjectError(
      error.reason === 'unsupported' ? 'CLOUD_DRAFT_UNSUPPORTED' : 'CLOUD_INVALID_RESPONSE',
      error.message,
      false,
      undefined,
      { cause: error },
    );
  }
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to refresh cloud projects.';
}
