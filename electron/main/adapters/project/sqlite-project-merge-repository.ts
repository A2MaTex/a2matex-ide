import type { DatabaseSync } from 'node:sqlite';

import type {
  ProjectMergeMetadata,
  ProjectMergeRepository,
  ProjectMergeSession,
  ProjectMergeSessionStatus,
} from '@application/project/project-merge.types';
import type {
  WorkflowAuthoringPayload,
  WorkflowMergeConflict,
  WorkflowMergeDecision,
  WorkflowMergeDiagnostic,
} from '@domain/project/workflow-merge.types';
import { parseStoredJson, serializeJson } from '@electron/main/persistence/json-storage';
import { SerializedProjectWriteQueue } from '@electron/main/persistence/serialized-project-write-queue';
import { withImmediateTransaction } from '@electron/main/persistence/studio-database';

interface MergeSessionRow {
  auto_merged_change_count: number;
  base_content_hash: string | null;
  base_metadata_json: string | null;
  base_payload_json: string | null;
  base_remote_version: number | null;
  conflicts_json: string;
  created_at: string;
  decisions_json: string;
  diagnostics_json: string;
  id: string;
  local_id: string;
  local_metadata_json: string;
  local_payload_json: string;
  local_revision: number;
  merged_metadata_json: string;
  merged_payload_json: string;
  remote_content_hash: string;
  remote_metadata_json: string;
  remote_payload_json: string;
  remote_project_id: string;
  remote_version: number;
  saved_local_revision: number | null;
  saved_metadata_revision: number | null;
  status: ProjectMergeSessionStatus;
  updated_at: string;
}

const SELECT_SESSION = `
  SELECT s.*, p.remote_project_id
  FROM project_merge_sessions s
  INNER JOIN projects p ON p.local_id = s.local_id
`;

const ACTIVE_STATUSES: readonly ProjectMergeSessionStatus[] = [
  'open',
  'ready',
  'saved-local',
  'syncing',
  'stale',
];

function required(value: string, label: string) {
  const normalized = value.trim();
  if (!normalized) throw new TypeError(`${label} is required`);
  return normalized;
}

function metadata(value: unknown): ProjectMergeMetadata {
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new TypeError('Merge metadata is invalid');
  }
  const name = Reflect.get(value, 'name');
  const description = Reflect.get(value, 'description');
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    (description !== null && typeof description !== 'string')
  ) {
    throw new TypeError('Merge metadata is invalid');
  }
  return { name, description };
}

function parseSession(row: MergeSessionRow): ProjectMergeSession {
  const conflicts = parseStoredJson(row.conflicts_json) as WorkflowMergeConflict[];
  const decisions = parseStoredJson(row.decisions_json) as Record<string, WorkflowMergeDecision>;
  const diagnostics = parseStoredJson(row.diagnostics_json) as WorkflowMergeDiagnostic[];
  return {
    autoMergedChangeCount: row.auto_merged_change_count,
    baseContentHash: row.base_content_hash,
    baseMetadata:
      row.base_metadata_json === null ? null : metadata(parseStoredJson(row.base_metadata_json)),
    basePayload:
      row.base_payload_json === null
        ? null
        : (parseStoredJson(row.base_payload_json) as WorkflowAuthoringPayload),
    baseRemoteVersion: row.base_remote_version,
    conflicts,
    createdAt: row.created_at,
    decisions,
    diagnostics,
    id: row.id,
    localId: row.local_id,
    localMetadata: metadata(parseStoredJson(row.local_metadata_json)),
    localPayload: parseStoredJson(row.local_payload_json) as WorkflowAuthoringPayload,
    localRevision: row.local_revision,
    mergedMetadata: metadata(parseStoredJson(row.merged_metadata_json)),
    mergedPayload: parseStoredJson(row.merged_payload_json) as WorkflowAuthoringPayload,
    remoteContentHash: row.remote_content_hash,
    remoteMetadata: metadata(parseStoredJson(row.remote_metadata_json)),
    remotePayload: parseStoredJson(row.remote_payload_json) as WorkflowAuthoringPayload,
    remoteProjectId: row.remote_project_id,
    remoteVersion: row.remote_version,
    savedLocalRevision: row.saved_local_revision,
    savedMetadataRevision: row.saved_metadata_revision,
    status: row.status,
    unresolvedConflictCount: conflicts.filter((item) => item.resolution === null).length,
    updatedAt: row.updated_at,
    valid: diagnostics.length === 0,
  };
}

export class SqliteProjectMergeRepository implements ProjectMergeRepository {
  private readonly writes = new SerializedProjectWriteQueue();

  constructor(private readonly database: DatabaseSync) {}

  async cleanupTerminal(accountScope: string, updatedBefore: string) {
    const scope = required(accountScope, 'accountScope');
    const cutoff = required(updatedBefore, 'updatedBefore');
    const result = this.database
      .prepare(
        `DELETE FROM project_merge_sessions
         WHERE status IN ('completed', 'cancelled')
           AND updated_at < ?
           AND local_id IN (SELECT local_id FROM projects WHERE account_scope = ?)`,
      )
      .run(cutoff, scope);
    return Number(result.changes);
  }

  async findActiveByLocalId(accountScope: string, localId: string) {
    const placeholders = ACTIVE_STATUSES.map(() => '?').join(', ');
    const row = this.database
      .prepare(
        `${SELECT_SESSION}
         WHERE p.account_scope = ? AND s.local_id = ? AND s.status IN (${placeholders})
         ORDER BY s.updated_at DESC LIMIT 1`,
      )
      .get(
        required(accountScope, 'accountScope'),
        required(localId, 'localId'),
        ...ACTIVE_STATUSES,
      ) as MergeSessionRow | undefined;
    return row ? parseSession(row) : null;
  }

  async findById(accountScope: string, sessionId: string) {
    const row = this.database
      .prepare(`${SELECT_SESSION} WHERE p.account_scope = ? AND s.id = ?`)
      .get(required(accountScope, 'accountScope'), required(sessionId, 'sessionId')) as
      MergeSessionRow | undefined;
    return row ? parseSession(row) : null;
  }

  async save(accountScope: string, session: ProjectMergeSession) {
    const scope = required(accountScope, 'accountScope');
    return this.writes.run(`${scope}\u0000${session.localId}`, () =>
      withImmediateTransaction(this.database, () => {
        const project = this.database
          .prepare('SELECT local_id FROM projects WHERE account_scope = ? AND local_id = ?')
          .get(scope, session.localId);
        if (!project) throw new TypeError('Local project was not found');
        this.database
          .prepare(
            `UPDATE project_merge_sessions
             SET status = 'cancelled', updated_at = ?
             WHERE local_id = ? AND id <> ?
               AND status IN ('open', 'ready', 'saved-local', 'syncing', 'stale')`,
          )
          .run(session.updatedAt, session.localId, session.id);
        this.database
          .prepare(
            `INSERT INTO project_merge_sessions (
               id, local_id, status, base_remote_version, base_content_hash,
               local_revision, remote_version, remote_content_hash,
               base_payload_json, local_payload_json, remote_payload_json, merged_payload_json,
               base_metadata_json, local_metadata_json, remote_metadata_json, merged_metadata_json,
               conflicts_json, decisions_json, diagnostics_json, auto_merged_change_count,
               saved_local_revision, saved_metadata_revision, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            session.id,
            session.localId,
            session.status,
            session.baseRemoteVersion,
            session.baseContentHash,
            session.localRevision,
            session.remoteVersion,
            session.remoteContentHash,
            session.basePayload === null ? null : serializeJson(session.basePayload),
            serializeJson(session.localPayload),
            serializeJson(session.remotePayload),
            serializeJson(session.mergedPayload),
            session.baseMetadata === null ? null : serializeJson(session.baseMetadata),
            serializeJson(session.localMetadata),
            serializeJson(session.remoteMetadata),
            serializeJson(session.mergedMetadata),
            serializeJson(session.conflicts),
            serializeJson(session.decisions),
            serializeJson(session.diagnostics),
            session.autoMergedChangeCount,
            session.savedLocalRevision,
            session.savedMetadataRevision,
            session.createdAt,
            session.updatedAt,
          );
        return parseSession(
          this.database
            .prepare(`${SELECT_SESSION} WHERE s.id = ?`)
            .get(session.id) as unknown as MergeSessionRow,
        );
      }),
    );
  }

  async update(accountScope: string, session: ProjectMergeSession) {
    const scope = required(accountScope, 'accountScope');
    return this.writes.run(`${scope}\u0000${session.localId}`, () =>
      withImmediateTransaction(this.database, () => {
        const result = this.database
          .prepare(
            `UPDATE project_merge_sessions
             SET status = ?, merged_payload_json = ?, merged_metadata_json = ?,
                 conflicts_json = ?, decisions_json = ?, diagnostics_json = ?,
                 auto_merged_change_count = ?, saved_local_revision = ?,
                 saved_metadata_revision = ?, updated_at = ?
             WHERE id = ? AND local_id IN (
               SELECT local_id FROM projects WHERE account_scope = ?
             )`,
          )
          .run(
            session.status,
            serializeJson(session.mergedPayload),
            serializeJson(session.mergedMetadata),
            serializeJson(session.conflicts),
            serializeJson(session.decisions),
            serializeJson(session.diagnostics),
            session.autoMergedChangeCount,
            session.savedLocalRevision,
            session.savedMetadataRevision,
            session.updatedAt,
            session.id,
            scope,
          );
        if (result.changes !== 1) throw new TypeError('Merge session was not found');
        return parseSession(
          this.database
            .prepare(`${SELECT_SESSION} WHERE s.id = ?`)
            .get(session.id) as unknown as MergeSessionRow,
        );
      }),
    );
  }

  async cancel(accountScope: string, sessionId: string, updatedAt: string) {
    const scope = required(accountScope, 'accountScope');
    const id = required(sessionId, 'sessionId');
    const row = await this.findById(scope, id);
    if (!row) throw new TypeError('Merge session was not found');
    await this.update(scope, { ...row, status: 'cancelled', updatedAt });
  }
}
