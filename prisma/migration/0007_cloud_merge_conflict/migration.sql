CREATE TABLE project_cloud_draft_baselines (
  local_id TEXT PRIMARY KEY REFERENCES projects(local_id) ON DELETE CASCADE,
  remote_version INTEGER NOT NULL CHECK (remote_version >= 1),
  content_hash TEXT NOT NULL,
  editor_graph_json TEXT NOT NULL,
  input_schema_json TEXT NOT NULL,
  remote_saved_at TEXT NOT NULL,
  captured_at TEXT NOT NULL
) STRICT;

CREATE TABLE project_merge_sessions (
  id TEXT PRIMARY KEY,
  local_id TEXT NOT NULL REFERENCES projects(local_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (
    status IN ('open', 'ready', 'saved-local', 'syncing', 'stale', 'completed', 'cancelled')
  ),
  base_remote_version INTEGER,
  base_content_hash TEXT,
  local_revision INTEGER NOT NULL CHECK (local_revision >= 0),
  remote_version INTEGER NOT NULL CHECK (remote_version >= 1),
  remote_content_hash TEXT NOT NULL,
  base_payload_json TEXT,
  local_payload_json TEXT NOT NULL,
  remote_payload_json TEXT NOT NULL,
  merged_payload_json TEXT NOT NULL,
  base_metadata_json TEXT,
  local_metadata_json TEXT NOT NULL,
  remote_metadata_json TEXT NOT NULL,
  merged_metadata_json TEXT NOT NULL,
  conflicts_json TEXT NOT NULL,
  decisions_json TEXT NOT NULL DEFAULT '{}',
  diagnostics_json TEXT NOT NULL DEFAULT '[]',
  auto_merged_change_count INTEGER NOT NULL DEFAULT 0 CHECK (auto_merged_change_count >= 0),
  saved_local_revision INTEGER CHECK (saved_local_revision >= 0),
  saved_metadata_revision INTEGER CHECK (saved_metadata_revision >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX project_merge_sessions_one_active
  ON project_merge_sessions (local_id)
  WHERE status IN ('open', 'ready', 'saved-local', 'syncing', 'stale');
