import type { DatabaseSync } from 'node:sqlite';

import {
  LocalProjectPersistenceError,
  type ApplyCloudProjectInput,
  type AcknowledgeRemoteDraftInput,
  type AcknowledgeRemoteMetadataInput,
  type ApplyMergedProjectInput,
  type CloudDraftAuthoringPayload,
  type CompleteMergedSyncInput,
  type CreateLocalProjectInput,
  type LocalDraftArtifacts,
  type LocalProjectDraftState,
  type LocalProjectRepository,
  type LocalProjectSnapshot,
  type LocalProjectSyncStatus,
  type ProjectCloudDraftBaseline,
  type ReplaceLocalFromCloudInput,
  type SaveLocalProjectInput,
  type SaveRuntimeCompilationInput,
} from '@application/project/local-project-repository';
import type { ProjectDocument } from '@domain/project/project';
import { projectDocumentSchema } from '@domain/project/project-schema';
import { objectValueSchema } from '@domain/schema/object-value-schema';
import type { JsonValue } from '@shared/types/json-value';
import {
  decodeWorkflowDocument,
  encodeWorkflowDocument,
} from '@domain/project/workflow-persistence';
import { validateWorkflowMergePayload } from '@domain/project/workflow-merge-validation';
import {
  LOCAL_PROJECT_NAME_NORMALIZATION_VERSION,
  normalizeProjectName,
} from '@domain/project/project-name';
import { toRuntimeEditorGraph } from '@application/runtime/to-runtime-editor-graph';
import { parseStoredJson, serializeJson } from '@electron/main/persistence/json-storage';
import { SerializedProjectWriteQueue } from '@electron/main/persistence/serialized-project-write-queue';
import { withImmediateTransaction } from '@electron/main/persistence/studio-database';

interface ProjectRow {
  account_scope: string;
  base_remote_description: string | null;
  base_remote_name: string | null;
  base_remote_version: number | null;
  content_hash: string | null;
  created_at: string;
  input_schema_json: string;
  last_synced_local_revision: number | null;
  local_id: string;
  local_revision: number;
  manifest_json: string;
  metadata_revision: number;
  metadata_synced_revision: number | null;
  observed_remote_version: number | null;
  remote_project_id: string | null;
  remote_create_pending: number;
  remote_saved_at: string | null;
  runtime_ir_json: string | null;
  runtime_ir_source_revision: number | null;
  runtime_ir_workflow_path: string | null;
  source_revision: number;
  sync_status: LocalProjectSyncStatus;
  updated_at: string;
  validation_summary_json: string;
  validation_source_revision: number | null;
}

interface WorkflowRow {
  document_json: string;
  workflow_path: string;
}

interface CloudDraftBaselineRow {
  captured_at: string;
  content_hash: string;
  editor_graph_json: string;
  input_schema_json: string;
  local_id: string;
  remote_saved_at: string;
  remote_version: number;
}

const DEFAULT_WORKFLOW_INPUT_SCHEMA = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false,
} as const;

const SELECT_PROJECT = `
  SELECT
    p.local_id,
    p.account_scope,
    p.remote_project_id,
    p.manifest_json,
    p.created_at,
    p.updated_at,
    d.local_revision,
    d.metadata_revision,
    d.metadata_synced_revision,
    d.base_remote_name,
    d.base_remote_description,
    d.base_remote_version,
    d.observed_remote_version,
    d.last_synced_local_revision,
    d.sync_status,
    d.content_hash,
    d.remote_saved_at,
    d.remote_create_pending,
    d.input_schema_json,
    d.runtime_ir_json,
    d.validation_summary_json,
    d.source_revision,
    d.runtime_ir_source_revision,
    d.validation_source_revision,
    d.runtime_ir_workflow_path
  FROM projects p
  INNER JOIN project_draft_state d ON d.local_id = p.local_id
`;

function projectKey(accountScope: string, localId: string) {
  return `${accountScope}\u0000${localId}`;
}

function requireIdentifier(value: string, label: string) {
  const normalized = value.trim();
  if (!normalized) throw new TypeError(`${label} must not be empty`);
  return normalized;
}

function isUniqueNameError(error: unknown) {
  return (
    error instanceof Error &&
    error.message.includes(
      'UNIQUE constraint failed: projects.account_scope, projects.normalized_name',
    )
  );
}

function mapWriteError(error: unknown): never {
  if (error instanceof LocalProjectPersistenceError) throw error;
  if (isUniqueNameError(error)) {
    throw new LocalProjectPersistenceError(
      'DUPLICATE_PROJECT_NAME',
      'A local project with the same normalized name already exists in this account',
      false,
      { cause: error },
    );
  }
  throw new LocalProjectPersistenceError(
    'TRANSACTION_FAILED',
    'The local project transaction failed',
    true,
    { cause: error },
  );
}

function parseProjectSnapshot(database: DatabaseSync, row: ProjectRow): LocalProjectSnapshot {
  try {
    const workflowRows = database
      .prepare(
        `SELECT workflow_path, document_json
         FROM workflow_documents
         WHERE local_id = ?
         ORDER BY workflow_path`,
      )
      .all(row.local_id) as unknown as WorkflowRow[];
    const workflows = Object.fromEntries(
      workflowRows.map((workflow) => [
        workflow.workflow_path,
        decodeWorkflowDocument(parseStoredJson(workflow.document_json)),
      ]),
    );
    const document = projectDocumentSchema.parse({
      manifest: parseStoredJson(row.manifest_json),
      workflows,
    });
    const draftState: LocalProjectDraftState = {
      baseRemoteDescription: row.base_remote_description,
      baseRemoteName: row.base_remote_name,
      baseRemoteVersion: row.base_remote_version,
      contentHash: row.content_hash,
      inputSchema: parseStoredJson(row.input_schema_json) as LocalDraftArtifacts['inputSchema'],
      lastSyncedLocalRevision: row.last_synced_local_revision,
      localRevision: row.local_revision,
      metadataRevision: row.metadata_revision,
      metadataSyncedRevision: row.metadata_synced_revision,
      observedRemoteVersion: row.observed_remote_version,
      remoteSavedAt: row.remote_saved_at,
      remoteCreatePending: row.remote_create_pending === 1,
      runtimeIr:
        row.runtime_ir_json === null
          ? null
          : (parseStoredJson(row.runtime_ir_json) as LocalDraftArtifacts['runtimeIr']),
      runtimeIrSourceRevision: row.runtime_ir_source_revision,
      runtimeIrWorkflowPath: row.runtime_ir_workflow_path,
      sourceRevision: row.source_revision,
      syncStatus: row.sync_status,
      validationSummary: parseStoredJson(
        row.validation_summary_json,
      ) as LocalDraftArtifacts['validationSummary'],
      validationSourceRevision: row.validation_source_revision,
    };

    return {
      accountScope: row.account_scope,
      createdAt: row.created_at,
      document,
      draftState,
      localId: row.local_id,
      remoteProjectId: row.remote_project_id,
      updatedAt: row.updated_at,
    };
  } catch (error) {
    throw new LocalProjectPersistenceError(
      'CORRUPTED_LOCAL_DATA',
      `Local project ${row.local_id} contains invalid persisted data`,
      false,
      { cause: error },
    );
  }
}

function readProject(
  database: DatabaseSync,
  accountScope: string,
  localId: string,
): LocalProjectSnapshot | null {
  const row = database
    .prepare(`${SELECT_PROJECT} WHERE p.account_scope = ? AND p.local_id = ?`)
    .get(accountScope, localId) as ProjectRow | undefined;
  return row ? parseProjectSnapshot(database, row) : null;
}

/** Rejects input schemas that the editor could not have produced before they reach the draft. */
function parseWorkflowInputSchema(raw: JsonValue): JsonValue {
  return objectValueSchema.parse(raw) as JsonValue;
}

function artifactsOf(snapshot: LocalProjectSnapshot): LocalDraftArtifacts {
  return {
    inputSchema: snapshot.draftState.inputSchema,
    runtimeIr: snapshot.draftState.runtimeIr,
    validationSummary: snapshot.draftState.validationSummary,
  };
}

function artifactsEqual(left: LocalDraftArtifacts, right: LocalDraftArtifacts) {
  return serializeJson(left) === serializeJson(right);
}

function entryEditorGraphEqual(left: ProjectDocument, right: ProjectDocument) {
  const leftPath = left.manifest.entryWorkflow;
  const rightPath = right.manifest.entryWorkflow;
  if (leftPath !== rightPath) return false;
  const leftWorkflow = left.workflows[leftPath];
  const rightWorkflow = right.workflows[rightPath];
  if (!leftWorkflow || !rightWorkflow) return false;
  return (
    serializeJson(toRuntimeEditorGraph(leftWorkflow)) ===
    serializeJson(toRuntimeEditorGraph(rightWorkflow))
  );
}

function writeWorkflows(
  database: DatabaseSync,
  localId: string,
  document: ProjectDocument,
  timestamp: string,
) {
  const insertWorkflow = database.prepare(
    `INSERT INTO workflow_documents (
      local_id, workflow_path, schema_version, document_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const [workflowPath, workflow] of Object.entries(document.workflows)) {
    insertWorkflow.run(
      localId,
      workflowPath,
      workflow.schemaVersion,
      serializeJson(encodeWorkflowDocument(workflow)),
      timestamp,
      timestamp,
    );
  }
}

function parseAuthoringPayload(payload: CloudDraftAuthoringPayload): CloudDraftAuthoringPayload {
  const parsed: CloudDraftAuthoringPayload = {
    editorGraph: parseStoredJson(
      serializeJson(encodeWorkflowDocument(decodeWorkflowDocument(payload.editorGraph))),
    ) as CloudDraftAuthoringPayload['editorGraph'],
    inputSchema: objectValueSchema.parse(
      payload.inputSchema,
    ) as CloudDraftAuthoringPayload['inputSchema'],
  };
  const diagnostics = validateWorkflowMergePayload(parsed);
  if (diagnostics.length > 0) {
    throw new TypeError(`Cloud authoring payload is invalid: ${diagnostics[0]!.code}`);
  }
  return parsed;
}

function writeCloudDraftBaseline(
  database: DatabaseSync,
  input: {
    capturedAt: string;
    contentHash: string;
    localId: string;
    payload: CloudDraftAuthoringPayload;
    remoteSavedAt: string;
    remoteVersion: number;
  },
) {
  const payload = parseAuthoringPayload(input.payload);
  database
    .prepare(
      `INSERT INTO project_cloud_draft_baselines (
         local_id, remote_version, content_hash, editor_graph_json,
         input_schema_json, remote_saved_at, captured_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (local_id) DO UPDATE SET
         remote_version = excluded.remote_version,
         content_hash = excluded.content_hash,
         editor_graph_json = excluded.editor_graph_json,
         input_schema_json = excluded.input_schema_json,
         remote_saved_at = excluded.remote_saved_at,
         captured_at = excluded.captured_at`,
    )
    .run(
      input.localId,
      input.remoteVersion,
      requireIdentifier(input.contentHash, 'contentHash'),
      serializeJson(payload.editorGraph),
      serializeJson(payload.inputSchema),
      requireIdentifier(input.remoteSavedAt, 'remoteSavedAt'),
      requireIdentifier(input.capturedAt, 'capturedAt'),
    );
}

function parseCloudDraftBaseline(row: CloudDraftBaselineRow): ProjectCloudDraftBaseline {
  const payload = parseAuthoringPayload({
    editorGraph: parseStoredJson(
      row.editor_graph_json,
    ) as CloudDraftAuthoringPayload['editorGraph'],
    inputSchema: parseStoredJson(
      row.input_schema_json,
    ) as CloudDraftAuthoringPayload['inputSchema'],
  });
  return {
    ...payload,
    capturedAt: row.captured_at,
    contentHash: row.content_hash,
    localId: row.local_id,
    remoteSavedAt: row.remote_saved_at,
    remoteVersion: row.remote_version,
  };
}

export class SqliteLocalProjectRepository implements LocalProjectRepository {
  constructor(
    private readonly database: DatabaseSync,
    private readonly writes = new SerializedProjectWriteQueue(),
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  private updateCheckpoint(
    accountScope: string,
    localId: string,
    operation: (current: LocalProjectSnapshot) => void,
  ) {
    const scope = requireIdentifier(accountScope, 'accountScope');
    const id = requireIdentifier(localId, 'localId');
    return this.writes.run(projectKey(scope, id), () => {
      try {
        return withImmediateTransaction(this.database, () => {
          const current = readProject(this.database, scope, id);
          if (!current) {
            throw new LocalProjectPersistenceError(
              'PROJECT_NOT_FOUND',
              `Local project ${id} was not found`,
            );
          }
          operation(current);
          return readProject(this.database, scope, id)!;
        });
      } catch (error) {
        return mapWriteError(error);
      }
    });
  }

  async applyMergedProject(input: ApplyMergedProjectInput): Promise<LocalProjectSnapshot> {
    const accountScope = requireIdentifier(input.accountScope, 'accountScope');
    const localId = requireIdentifier(input.localId, 'localId');
    const sessionId = requireIdentifier(input.sessionId, 'sessionId');
    if (!Number.isSafeInteger(input.expectedLocalRevision) || input.expectedLocalRevision < 0) {
      throw new TypeError('expectedLocalRevision must be a non-negative safe integer');
    }
    return this.writes.run(projectKey(accountScope, localId), () => {
      try {
        const payload = parseAuthoringPayload(input.payload);
        const mergedWorkflow = decodeWorkflowDocument(payload.editorGraph);
        const name = requireIdentifier(input.metadata.name, 'name');
        if (name.length > 255 || (input.metadata.description?.length ?? 0) > 4_000) {
          throw new TypeError('Merged project metadata exceeds its supported size');
        }
        return withImmediateTransaction(this.database, () => {
          const current = readProject(this.database, accountScope, localId);
          if (!current) {
            throw new LocalProjectPersistenceError(
              'PROJECT_NOT_FOUND',
              `Local project ${localId} was not found`,
            );
          }
          const mergeSession = this.database
            .prepare(
              `SELECT status, local_revision
               FROM project_merge_sessions
               WHERE id = ? AND local_id = ?`,
            )
            .get(sessionId, localId) as { local_revision: number; status: string } | undefined;
          if (
            !mergeSession ||
            mergeSession.status !== 'ready' ||
            mergeSession.local_revision !== input.expectedLocalRevision ||
            current.draftState.localRevision !== input.expectedLocalRevision
          ) {
            if (mergeSession) {
              this.database
                .prepare(
                  `UPDATE project_merge_sessions SET status = 'stale', updated_at = ? WHERE id = ?`,
                )
                .run(this.now(), sessionId);
            }
            throw new LocalProjectPersistenceError(
              'LOCAL_REVISION_CONFLICT',
              'The local project changed while the merge was being reviewed',
              true,
            );
          }

          const entryWorkflow = current.document.manifest.entryWorkflow;
          const document = projectDocumentSchema.parse({
            ...current.document,
            manifest: {
              ...current.document.manifest,
              name,
              ...(input.metadata.description
                ? { description: input.metadata.description }
                : { description: undefined }),
            },
            workflows: {
              ...current.document.workflows,
              [entryWorkflow]: mergedWorkflow,
            },
          });
          const timestamp = this.now();
          const localRevision = current.draftState.localRevision + 1;
          const sourceChanged =
            !entryEditorGraphEqual(current.document, document) ||
            serializeJson(current.draftState.inputSchema) !== serializeJson(payload.inputSchema);
          const metadataChanged =
            current.document.manifest.name !== document.manifest.name ||
            (current.document.manifest.description ?? null) !==
              (document.manifest.description ?? null);
          const sourceRevision = current.draftState.sourceRevision + (sourceChanged ? 1 : 0);
          const metadataRevision = current.draftState.metadataRevision + (metadataChanged ? 1 : 0);

          this.database
            .prepare(
              `UPDATE projects
               SET name = ?, normalized_name = ?, description = ?, manifest_json = ?, updated_at = ?
               WHERE account_scope = ? AND local_id = ?`,
            )
            .run(
              document.manifest.name,
              normalizeProjectName(document.manifest.name),
              document.manifest.description ?? null,
              serializeJson(document.manifest),
              timestamp,
              accountScope,
              localId,
            );
          this.database
            .prepare(
              `UPDATE workflow_documents
               SET schema_version = ?, document_json = ?, updated_at = ?
               WHERE local_id = ? AND workflow_path = ?`,
            )
            .run(
              mergedWorkflow.schemaVersion,
              serializeJson(encodeWorkflowDocument(mergedWorkflow)),
              timestamp,
              localId,
              entryWorkflow,
            );
          this.database
            .prepare(
              `UPDATE project_draft_state
               SET local_revision = ?, metadata_revision = ?, sync_status = 'local-ahead',
                   input_schema_json = ?,
                   runtime_ir_json = CASE WHEN ? THEN NULL ELSE runtime_ir_json END,
                   validation_summary_json = CASE WHEN ? THEN '{}' ELSE validation_summary_json END,
                   source_revision = ?,
                   runtime_ir_source_revision = CASE WHEN ? THEN NULL ELSE runtime_ir_source_revision END,
                   validation_source_revision = CASE WHEN ? THEN NULL ELSE validation_source_revision END,
                   runtime_ir_workflow_path = CASE WHEN ? THEN NULL ELSE runtime_ir_workflow_path END
               WHERE local_id = ?`,
            )
            .run(
              localRevision,
              metadataRevision,
              serializeJson(payload.inputSchema),
              sourceChanged ? 1 : 0,
              sourceChanged ? 1 : 0,
              sourceRevision,
              sourceChanged ? 1 : 0,
              sourceChanged ? 1 : 0,
              sourceChanged ? 1 : 0,
              localId,
            );
          this.database
            .prepare(
              `UPDATE project_merge_sessions
               SET status = 'saved-local', saved_local_revision = ?,
                   saved_metadata_revision = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(localRevision, metadataRevision, timestamp, sessionId);
          return readProject(this.database, accountScope, localId)!;
        });
      } catch (error) {
        return mapWriteError(error);
      }
    });
  }

  async completeMergedSync(input: CompleteMergedSyncInput): Promise<LocalProjectSnapshot> {
    const accountScope = requireIdentifier(input.accountScope, 'accountScope');
    const localId = requireIdentifier(input.localId, 'localId');
    const sessionId = requireIdentifier(input.sessionId, 'sessionId');
    if (!Number.isSafeInteger(input.remoteVersion) || input.remoteVersion < 1) {
      throw new TypeError('remoteVersion must be a positive safe integer');
    }
    return this.writes.run(projectKey(accountScope, localId), () => {
      try {
        return withImmediateTransaction(this.database, () => {
          const current = readProject(this.database, accountScope, localId);
          if (!current) {
            throw new LocalProjectPersistenceError(
              'PROJECT_NOT_FOUND',
              `Local project ${localId} was not found`,
            );
          }
          const mergeSession = this.database
            .prepare(
              `SELECT status, saved_local_revision, saved_metadata_revision
               FROM project_merge_sessions
               WHERE id = ? AND local_id = ?`,
            )
            .get(sessionId, localId) as
            | {
                saved_local_revision: number | null;
                saved_metadata_revision: number | null;
                status: string;
              }
            | undefined;
          if (
            !mergeSession ||
            mergeSession.status !== 'syncing' ||
            mergeSession.saved_local_revision === null ||
            mergeSession.saved_metadata_revision === null
          ) {
            throw new LocalProjectPersistenceError(
              'TRANSACTION_FAILED',
              'The merge session is not ready to complete cloud sync',
            );
          }
          const timestamp = this.now();
          const clean =
            current.draftState.localRevision === mergeSession.saved_local_revision &&
            current.draftState.metadataRevision === mergeSession.saved_metadata_revision;
          this.database
            .prepare(
              `UPDATE project_draft_state
               SET metadata_synced_revision = ?, base_remote_name = ?,
                   base_remote_description = ?, base_remote_version = ?,
                   observed_remote_version = ?, last_synced_local_revision = ?,
                   content_hash = ?, remote_saved_at = ?, sync_status = ?
               WHERE local_id = ?`,
            )
            .run(
              mergeSession.saved_metadata_revision,
              requireIdentifier(input.acceptedMetadata.name, 'acceptedMetadata.name'),
              input.acceptedMetadata.description,
              input.remoteVersion,
              input.remoteVersion,
              mergeSession.saved_local_revision,
              requireIdentifier(input.contentHash, 'contentHash'),
              requireIdentifier(input.remoteSavedAt, 'remoteSavedAt'),
              clean ? 'synced' : 'local-ahead',
              localId,
            );
          writeCloudDraftBaseline(this.database, {
            capturedAt: timestamp,
            contentHash: input.contentHash,
            localId,
            payload: input.acceptedPayload,
            remoteSavedAt: input.remoteSavedAt,
            remoteVersion: input.remoteVersion,
          });
          this.database
            .prepare(
              `UPDATE project_merge_sessions
               SET status = 'completed', updated_at = ?
               WHERE id = ? AND status = 'syncing'`,
            )
            .run(timestamp, sessionId);
          return readProject(this.database, accountScope, localId)!;
        });
      } catch (error) {
        return mapWriteError(error);
      }
    });
  }

  async beginRemoteCreate(accountScope: string, localId: string) {
    return this.updateCheckpoint(accountScope, localId, (current) => {
      this.database
        .prepare(
          `UPDATE project_draft_state
           SET remote_create_pending = 1, sync_status = 'syncing'
           WHERE local_id = ?`,
        )
        .run(current.localId);
    });
  }

  async bindRemoteProject(accountScope: string, localId: string, remoteProjectId: string) {
    const remoteId = requireIdentifier(remoteProjectId, 'remoteProjectId');
    return this.updateCheckpoint(accountScope, localId, (current) => {
      this.database
        .prepare(
          `UPDATE projects SET remote_project_id = ?
           WHERE account_scope = ? AND local_id = ?`,
        )
        .run(remoteId, current.accountScope, current.localId);
      this.database
        .prepare(
          `UPDATE project_draft_state
           SET remote_create_pending = 0, sync_status = 'syncing'
           WHERE local_id = ?`,
        )
        .run(current.localId);
    });
  }

  async acknowledgeMetadata(input: AcknowledgeRemoteMetadataInput) {
    if (!Number.isSafeInteger(input.revision) || input.revision < 0) {
      throw new TypeError('revision must be a non-negative safe integer');
    }
    const name = requireIdentifier(input.name, 'name');
    return this.updateCheckpoint(input.accountScope, input.localId, (current) => {
      this.database
        .prepare(
          `UPDATE project_draft_state
           SET metadata_synced_revision = ?, base_remote_name = ?, base_remote_description = ?
           WHERE local_id = ?`,
        )
        .run(input.revision, name, input.description, current.localId);
    });
  }

  async acknowledgeRemoteDraft(input: AcknowledgeRemoteDraftInput) {
    if (!Number.isSafeInteger(input.remoteVersion) || input.remoteVersion < 1) {
      throw new TypeError('remoteVersion must be a positive safe integer');
    }
    if (!Number.isSafeInteger(input.syncedLocalRevision) || input.syncedLocalRevision < 0) {
      throw new TypeError('syncedLocalRevision must be a non-negative safe integer');
    }
    return this.updateCheckpoint(input.accountScope, input.localId, (current) => {
      const clean =
        current.draftState.localRevision === input.syncedLocalRevision &&
        current.draftState.metadataRevision === current.draftState.metadataSyncedRevision;
      this.database
        .prepare(
          `UPDATE project_draft_state
           SET base_remote_version = ?, observed_remote_version = ?,
               last_synced_local_revision = ?, content_hash = ?, remote_saved_at = ?,
               sync_status = ?
           WHERE local_id = ?`,
        )
        .run(
          input.remoteVersion,
          input.remoteVersion,
          input.syncedLocalRevision,
          requireIdentifier(input.contentHash, 'contentHash'),
          requireIdentifier(input.remoteSavedAt, 'remoteSavedAt'),
          clean ? 'synced' : 'local-ahead',
          current.localId,
        );
      writeCloudDraftBaseline(this.database, {
        capturedAt: this.now(),
        contentHash: input.contentHash,
        localId: current.localId,
        payload: input.acceptedPayload,
        remoteSavedAt: input.remoteSavedAt,
        remoteVersion: input.remoteVersion,
      });
    });
  }

  async setSyncStatus(accountScope: string, localId: string, status: LocalProjectSyncStatus) {
    return this.updateCheckpoint(accountScope, localId, (current) => {
      this.database
        .prepare('UPDATE project_draft_state SET sync_status = ? WHERE local_id = ?')
        .run(status, current.localId);
    });
  }

  async observeRemote(
    accountScope: string,
    localId: string,
    observedRemoteVersion: number | null,
    status: Extract<LocalProjectSyncStatus, 'conflict' | 'remote-ahead'>,
  ) {
    return this.updateCheckpoint(accountScope, localId, (current) => {
      this.database
        .prepare(
          `UPDATE project_draft_state
           SET observed_remote_version = ?, sync_status = ?
           WHERE local_id = ?`,
        )
        .run(observedRemoteVersion, status, current.localId);
    });
  }

  async completeSyncCheck(accountScope: string, localId: string, observedRemoteVersion: number) {
    return this.updateCheckpoint(accountScope, localId, (current) => {
      const clean =
        current.draftState.localRevision === current.draftState.lastSyncedLocalRevision &&
        current.draftState.metadataRevision === current.draftState.metadataSyncedRevision;
      this.database
        .prepare(
          `UPDATE project_draft_state
           SET observed_remote_version = ?, sync_status = ?
           WHERE local_id = ?`,
        )
        .run(observedRemoteVersion, clean ? 'synced' : 'local-ahead', current.localId);
    });
  }

  async create(input: CreateLocalProjectInput): Promise<LocalProjectSnapshot> {
    const accountScope = requireIdentifier(input.accountScope, 'accountScope');
    const localId = requireIdentifier(input.localId, 'localId');

    return this.writes.run(projectKey(accountScope, localId), () => {
      try {
        const document = projectDocumentSchema.parse(input.document);
        const timestamp = this.now();
        withImmediateTransaction(this.database, () => {
          this.database
            .prepare(
              `INSERT INTO projects (
                local_id, account_scope, remote_project_id, name, normalized_name,
                name_normalization_version, description, manifest_json, created_at, updated_at
              ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              localId,
              accountScope,
              document.manifest.name,
              normalizeProjectName(document.manifest.name),
              LOCAL_PROJECT_NAME_NORMALIZATION_VERSION,
              document.manifest.description ?? null,
              serializeJson(document.manifest),
              timestamp,
              timestamp,
            );

          writeWorkflows(this.database, localId, document, timestamp);
          this.database
            .prepare('INSERT INTO project_draft_state (local_id, input_schema_json) VALUES (?, ?)')
            .run(localId, serializeJson(DEFAULT_WORKFLOW_INPUT_SCHEMA));
        });

        return readProject(this.database, accountScope, localId)!;
      } catch (error) {
        return mapWriteError(error);
      }
    });
  }

  async findById(accountScope: string, localId: string): Promise<LocalProjectSnapshot | null> {
    return readProject(
      this.database,
      requireIdentifier(accountScope, 'accountScope'),
      requireIdentifier(localId, 'localId'),
    );
  }

  async findByRemoteId(
    accountScope: string,
    remoteProjectId: string,
  ): Promise<LocalProjectSnapshot | null> {
    const scope = requireIdentifier(accountScope, 'accountScope');
    const remoteId = requireIdentifier(remoteProjectId, 'remoteProjectId');
    const row = this.database
      .prepare(`${SELECT_PROJECT} WHERE p.account_scope = ? AND p.remote_project_id = ?`)
      .get(scope, remoteId) as ProjectRow | undefined;
    return row ? parseProjectSnapshot(this.database, row) : null;
  }

  async getCloudDraftBaseline(
    accountScope: string,
    localId: string,
  ): Promise<ProjectCloudDraftBaseline | null> {
    const row = this.database
      .prepare(
        `SELECT b.local_id, b.remote_version, b.content_hash, b.editor_graph_json,
                b.input_schema_json, b.remote_saved_at, b.captured_at
         FROM project_cloud_draft_baselines b
         INNER JOIN projects p ON p.local_id = b.local_id
         WHERE p.account_scope = ? AND b.local_id = ?`,
      )
      .get(
        requireIdentifier(accountScope, 'accountScope'),
        requireIdentifier(localId, 'localId'),
      ) as CloudDraftBaselineRow | undefined;
    if (!row) return null;
    try {
      return parseCloudDraftBaseline(row);
    } catch (error) {
      throw new LocalProjectPersistenceError(
        'CORRUPTED_LOCAL_DATA',
        `Cloud draft baseline for local project ${localId} is invalid`,
        false,
        { cause: error },
      );
    }
  }

  async list(accountScope: string): Promise<LocalProjectSnapshot[]> {
    const normalizedScope = requireIdentifier(accountScope, 'accountScope');
    const rows = this.database
      .prepare(`${SELECT_PROJECT} WHERE p.account_scope = ? ORDER BY p.updated_at DESC, p.local_id`)
      .all(normalizedScope) as unknown as ProjectRow[];
    return rows.map((row) => parseProjectSnapshot(this.database, row));
  }

  async materializeCloudProject(input: ApplyCloudProjectInput): Promise<LocalProjectSnapshot> {
    const accountScope = requireIdentifier(input.accountScope, 'accountScope');
    const localId = requireIdentifier(input.localId, 'localId');
    const remoteProjectId = requireIdentifier(input.remoteProjectId, 'remoteProjectId');
    return this.writes.run(projectKey(accountScope, localId), () => {
      try {
        const document = projectDocumentSchema.parse(input.document);
        const timestamp = this.now();
        return withImmediateTransaction(this.database, () => {
          const existing = this.database
            .prepare(`${SELECT_PROJECT} WHERE p.account_scope = ? AND p.remote_project_id = ?`)
            .get(accountScope, remoteProjectId) as ProjectRow | undefined;
          if (existing) return parseProjectSnapshot(this.database, existing);

          this.database
            .prepare(
              `INSERT INTO projects (
                local_id, account_scope, remote_project_id, name, normalized_name,
                name_normalization_version, description, manifest_json, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              localId,
              accountScope,
              remoteProjectId,
              document.manifest.name,
              normalizeProjectName(document.manifest.name),
              LOCAL_PROJECT_NAME_NORMALIZATION_VERSION,
              document.manifest.description ?? null,
              serializeJson(document.manifest),
              timestamp,
              timestamp,
            );
          writeWorkflows(this.database, localId, document, timestamp);
          this.database
            .prepare(
              `INSERT INTO project_draft_state (
                local_id, metadata_synced_revision, base_remote_name,
                base_remote_description, base_remote_version, observed_remote_version,
                last_synced_local_revision, sync_status, content_hash, remote_saved_at,
                input_schema_json, runtime_ir_json, validation_summary_json
              ) VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              localId,
              requireIdentifier(input.baseRemoteName, 'baseRemoteName'),
              input.baseRemoteDescription,
              input.remoteVersion,
              input.remoteVersion,
              input.remoteVersion === null ? null : 0,
              input.remoteVersion === null ? 'local-ahead' : 'synced',
              input.contentHash,
              input.remoteSavedAt,
              serializeJson(input.artifacts.inputSchema),
              input.artifacts.runtimeIr === null ? null : serializeJson(input.artifacts.runtimeIr),
              serializeJson(input.artifacts.validationSummary),
            );
          if (input.remoteVersion !== null) {
            if (!input.contentHash || !input.remoteSavedAt || !input.acceptedPayload) {
              throw new LocalProjectPersistenceError(
                'TRANSACTION_FAILED',
                'A complete cloud draft baseline is required when materializing a cloud draft',
              );
            }
            writeCloudDraftBaseline(this.database, {
              capturedAt: timestamp,
              contentHash: input.contentHash,
              localId,
              payload: input.acceptedPayload,
              remoteSavedAt: input.remoteSavedAt,
              remoteVersion: input.remoteVersion,
            });
          }
          return readProject(this.database, accountScope, localId)!;
        });
      } catch (error) {
        return mapWriteError(error);
      }
    });
  }

  async replaceFromCloud(input: ReplaceLocalFromCloudInput): Promise<LocalProjectSnapshot> {
    const accountScope = requireIdentifier(input.accountScope, 'accountScope');
    const localId = requireIdentifier(input.localId, 'localId');
    const remoteProjectId = requireIdentifier(input.remoteProjectId, 'remoteProjectId');
    return this.writes.run(projectKey(accountScope, localId), () => {
      try {
        const document = projectDocumentSchema.parse(input.document);
        return withImmediateTransaction(this.database, () => {
          const current = readProject(this.database, accountScope, localId);
          if (!current) {
            throw new LocalProjectPersistenceError(
              'PROJECT_NOT_FOUND',
              `Local project ${localId} was not found`,
            );
          }
          const clean =
            current.draftState.localRevision === current.draftState.lastSyncedLocalRevision &&
            current.draftState.metadataRevision === current.draftState.metadataSyncedRevision;
          if (
            current.remoteProjectId !== remoteProjectId ||
            current.draftState.localRevision !== input.expectedLocalRevision ||
            !clean
          ) {
            throw new LocalProjectPersistenceError(
              'LOCAL_REVISION_CONFLICT',
              'Local project changed while the cloud draft was loading',
              true,
            );
          }
          if (input.remoteVersion === null || !input.contentHash || !input.remoteSavedAt) {
            throw new LocalProjectPersistenceError(
              'TRANSACTION_FAILED',
              'A remote draft baseline is required when replacing a local project',
            );
          }
          if (!input.acceptedPayload) {
            throw new LocalProjectPersistenceError(
              'TRANSACTION_FAILED',
              'An accepted cloud authoring payload is required when replacing a local project',
            );
          }

          const timestamp = this.now();
          const localRevision = current.draftState.localRevision + 1;
          const sourceChanged =
            !entryEditorGraphEqual(current.document, document) ||
            serializeJson(current.draftState.inputSchema) !==
              serializeJson(input.artifacts.inputSchema);
          const sourceRevision = current.draftState.sourceRevision + (sourceChanged ? 1 : 0);
          const metadataChanged =
            current.document.manifest.name !== document.manifest.name ||
            (current.document.manifest.description ?? null) !==
              (document.manifest.description ?? null);
          const metadataRevision = current.draftState.metadataRevision + (metadataChanged ? 1 : 0);
          this.database
            .prepare(
              `UPDATE projects
               SET name = ?, normalized_name = ?, description = ?, manifest_json = ?, updated_at = ?
               WHERE account_scope = ? AND local_id = ?`,
            )
            .run(
              document.manifest.name,
              normalizeProjectName(document.manifest.name),
              document.manifest.description ?? null,
              serializeJson(document.manifest),
              timestamp,
              accountScope,
              localId,
            );
          this.database.prepare('DELETE FROM workflow_documents WHERE local_id = ?').run(localId);
          writeWorkflows(this.database, localId, document, timestamp);
          this.database
            .prepare(
              `UPDATE project_draft_state
               SET local_revision = ?, last_synced_local_revision = ?,
                   metadata_revision = ?, metadata_synced_revision = ?,
                   base_remote_name = ?, base_remote_description = ?,
                   base_remote_version = ?, observed_remote_version = ?, sync_status = 'synced',
                   content_hash = ?, remote_saved_at = ?, input_schema_json = ?,
                   runtime_ir_json = ?, validation_summary_json = ?, source_revision = ?,
                   runtime_ir_source_revision = NULL, validation_source_revision = NULL,
                   runtime_ir_workflow_path = NULL
               WHERE local_id = ?`,
            )
            .run(
              localRevision,
              localRevision,
              metadataRevision,
              metadataRevision,
              requireIdentifier(input.baseRemoteName, 'baseRemoteName'),
              input.baseRemoteDescription,
              input.remoteVersion,
              input.remoteVersion,
              input.contentHash,
              input.remoteSavedAt,
              serializeJson(input.artifacts.inputSchema),
              input.artifacts.runtimeIr === null ? null : serializeJson(input.artifacts.runtimeIr),
              serializeJson(input.artifacts.validationSummary),
              sourceRevision,
              localId,
            );
          writeCloudDraftBaseline(this.database, {
            capturedAt: timestamp,
            contentHash: input.contentHash,
            localId,
            payload: input.acceptedPayload,
            remoteSavedAt: input.remoteSavedAt,
            remoteVersion: input.remoteVersion,
          });
          return readProject(this.database, accountScope, localId)!;
        });
      } catch (error) {
        return mapWriteError(error);
      }
    });
  }

  async save(input: SaveLocalProjectInput): Promise<LocalProjectSnapshot> {
    const accountScope = requireIdentifier(input.accountScope, 'accountScope');
    const localId = requireIdentifier(input.localId, 'localId');

    return this.writes.run(projectKey(accountScope, localId), () => {
      try {
        const document = projectDocumentSchema.parse(input.document);
        return withImmediateTransaction(this.database, () => {
          const current = readProject(this.database, accountScope, localId);
          if (!current) {
            throw new LocalProjectPersistenceError(
              'PROJECT_NOT_FOUND',
              `Local project ${localId} was not found`,
            );
          }
          if (current.draftState.localRevision !== input.expectedLocalRevision) {
            throw new LocalProjectPersistenceError(
              'LOCAL_REVISION_CONFLICT',
              `Expected local revision ${input.expectedLocalRevision}, found ${current.draftState.localRevision}`,
              true,
            );
          }

          const persistedArtifacts = artifactsOf(current);
          const metadataChanged =
            serializeJson(current.document.manifest) !== serializeJson(document.manifest);
          const workflowsChanged =
            serializeJson(current.document.workflows) !== serializeJson(document.workflows);
          const requestedArtifacts =
            input.artifacts ??
            (input.inputSchema === undefined
              ? persistedArtifacts
              : {
                  ...persistedArtifacts,
                  inputSchema: parseWorkflowInputSchema(input.inputSchema),
                });
          const inputSchemaChanged =
            serializeJson(requestedArtifacts.inputSchema) !==
            serializeJson(persistedArtifacts.inputSchema);
          const sourceChanged =
            !entryEditorGraphEqual(current.document, document) || inputSchemaChanged;
          const artifacts = sourceChanged
            ? { ...requestedArtifacts, runtimeIr: null, validationSummary: {} }
            : requestedArtifacts;
          const draftArtifactsChanged = !artifactsEqual(persistedArtifacts, artifacts);
          if (!metadataChanged && !workflowsChanged && !draftArtifactsChanged) return current;

          const timestamp = this.now();
          const localRevision = current.draftState.localRevision + 1;
          const sourceRevision = current.draftState.sourceRevision + (sourceChanged ? 1 : 0);
          const metadataRevision = current.draftState.metadataRevision + (metadataChanged ? 1 : 0);
          const syncStatus: LocalProjectSyncStatus = current.remoteProjectId
            ? 'local-ahead'
            : 'local-only';

          this.database
            .prepare(
              `UPDATE projects
               SET name = ?, normalized_name = ?, description = ?, manifest_json = ?, updated_at = ?
               WHERE account_scope = ? AND local_id = ?`,
            )
            .run(
              document.manifest.name,
              normalizeProjectName(document.manifest.name),
              document.manifest.description ?? null,
              serializeJson(document.manifest),
              timestamp,
              accountScope,
              localId,
            );

          if (workflowsChanged) {
            this.database.prepare('DELETE FROM workflow_documents WHERE local_id = ?').run(localId);
            writeWorkflows(this.database, localId, document, timestamp);
          }

          this.database
            .prepare(
              `UPDATE project_draft_state
               SET local_revision = ?, metadata_revision = ?, sync_status = ?,
                   input_schema_json = ?, runtime_ir_json = ?, validation_summary_json = ?,
                   source_revision = ?,
                   runtime_ir_source_revision = ?, validation_source_revision = ?,
                   runtime_ir_workflow_path = ?
               WHERE local_id = ?`,
            )
            .run(
              localRevision,
              metadataRevision,
              syncStatus,
              serializeJson(artifacts.inputSchema),
              artifacts.runtimeIr === null ? null : serializeJson(artifacts.runtimeIr),
              serializeJson(artifacts.validationSummary),
              sourceRevision,
              sourceChanged ? null : current.draftState.runtimeIrSourceRevision,
              sourceChanged ? null : current.draftState.validationSourceRevision,
              sourceChanged ? null : current.draftState.runtimeIrWorkflowPath,
              localId,
            );

          return readProject(this.database, accountScope, localId)!;
        });
      } catch (error) {
        return mapWriteError(error);
      }
    });
  }

  async saveRuntimeCompilation(input: SaveRuntimeCompilationInput): Promise<LocalProjectSnapshot> {
    const accountScope = requireIdentifier(input.accountScope, 'accountScope');
    const localId = requireIdentifier(input.localId, 'localId');
    const workflowPath = requireIdentifier(input.workflowPath, 'workflowPath');
    if (!Number.isSafeInteger(input.expectedSourceRevision) || input.expectedSourceRevision < 0) {
      throw new TypeError('expectedSourceRevision must be a non-negative safe integer');
    }

    return this.writes.run(projectKey(accountScope, localId), () => {
      try {
        return withImmediateTransaction(this.database, () => {
          const current = readProject(this.database, accountScope, localId);
          if (!current) {
            throw new LocalProjectPersistenceError(
              'PROJECT_NOT_FOUND',
              `Local project ${localId} was not found`,
            );
          }
          if (
            current.draftState.sourceRevision !== input.expectedSourceRevision ||
            current.document.manifest.entryWorkflow !== workflowPath ||
            !current.document.workflows[workflowPath]
          ) {
            throw new LocalProjectPersistenceError(
              'LOCAL_REVISION_CONFLICT',
              'The workflow source changed while the local Runtime was compiling it.',
              true,
            );
          }
          this.database
            .prepare(
              `UPDATE project_draft_state
               SET runtime_ir_json = ?, validation_summary_json = ?,
                   runtime_ir_source_revision = ?, validation_source_revision = ?,
                   runtime_ir_workflow_path = ?
               WHERE local_id = ? AND source_revision = ?`,
            )
            .run(
              input.runtimeIr === null ? null : serializeJson(input.runtimeIr),
              serializeJson(input.validationSummary),
              input.runtimeIr === null ? null : input.expectedSourceRevision,
              input.expectedSourceRevision,
              input.runtimeIr === null ? null : workflowPath,
              localId,
              input.expectedSourceRevision,
            );
          return readProject(this.database, accountScope, localId)!;
        });
      } catch (error) {
        return mapWriteError(error);
      }
    });
  }
}
