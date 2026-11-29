# A2MaTeX Studio — Cloud Project Merge Conflict Implementation Plan

**Status:** Đang triển khai — core Phase 0–6 đã có code; Phase 5 còn browser/component QA và Phase 7 còn staging rollout

**Date:** 2026-11-28

**Architecture:** Local-first / Explicit Cloud Sync / Three-way structural merge / Optimistic locking

**Related:** `implementation/cloud-project-draft-integration.md`

## 0. Trạng thái triển khai đã kiểm tra ngày 2026-11-28

| Phase | Trạng thái                     | Bằng chứng hiện tại                                                                                                                                                                                                                                                                                                    |
| ----- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | Core complete                  | Typed sync result, merge/session contracts và fixtures unit đã có. Acceptance matrix đầy đủ cho mọi edge case lớn vẫn cần mở rộng.                                                                                                                                                                                     |
| 1     | Implemented, tests missing     | Migration v7, durable baseline và atomic acknowledgement đã có code; file SQLite integration test được cấu hình nhưng hiện không tồn tại trong worktree.                                                                                                                                                               |
| 2     | Core complete, tests missing   | Pure structural merge, deterministic conflict IDs và integrity validation đã có code. Catalog port validation và file unit test được cấu hình vẫn còn thiếu.                                                                                                                                                           |
| 3     | Implemented, tests missing     | Session persistence/resume, decision replay, local CAS save và derived-cache invalidation đã có code; state-machine/integration test chưa có trong worktree.                                                                                                                                                           |
| 4     | Complete                       | Trusted IPC, runtime input validation, preload/host client và renderer merge store. Renderer không gửi remote version/project binding.                                                                                                                                                                                 |
| 5     | Implemented, browser QA passed | Full-screen GitHub-style Local/Cloud Changes diff, Cloud → Local conflict action, compact graph preview song song, theme-aware Light/Dark colors, Local/Cloud/Custom/Reset actions, validation/stale banners và resume entry points. Browser mock QA đã qua ở Light/Dark; component accessibility tests vẫn còn thiếu. |
| 6     | Implemented, tests missing     | Remote preflight, reviewed-version PUT, stale guard, lost-response reconciliation và atomic baseline/session completion đã có code; integration test được cấu hình nhưng hiện không tồn tại trong worktree.                                                                                                            |
| 7     | Partial                        | Structured events không chứa workflow content và cleanup session terminal sau 30 ngày đã có. Chưa chạy multi-device staging E2E, packaging smoke hoặc feature rollout metrics.                                                                                                                                         |

Quality gates hiện tại: ESLint, Prettier check, TypeScript typecheck, `git diff --check` và browser
mock QA Light/Dark đã pass. `npm run test:merge` hiện fail với `No test files found` vì ba file được
include trong `vitest.merge.config.ts` chưa tồn tại. Trong lúc khởi động browser QA, `npm run dev` đã
vô tình trigger `build:electron` trước khi được dừng; không chạy production build hoặc packaging.

Giới hạn contract còn lại: Draft API có `expectedVersion`, nhưng Project metadata API hiện không có
version/CAS. Client đã preflight và GET xác nhận metadata ngay sau update, nhưng không thể bảo đảm tuyệt
đối rằng metadata không bị ghi đè trong race window nếu backend chưa bổ sung optimistic locking.

## 1. Mục tiêu

Khi user nhấn **Sync**, Studio phải so sánh workflow bền vững trong SQLite với Cloud Draft hiện tại.
Nếu local và cloud cùng thay đổi từ lần sync thành công gần nhất, Studio không upload và cũng không
download ngầm. Thay vào đó, Studio mở một màn hình review thay đổi theo phong cách GitHub để user tạo
ra một workflow kết quả duy nhất.

Sau khi mọi conflict đã được xử lý và workflow kết quả hợp lệ, user có thể:

1. Lưu workflow đã merge vào SQLite.
2. Nhấn **Sync merged workflow**.
3. Studio kiểm tra lại cloud version.
4. Nếu cloud chưa đổi thêm, PUT workflow kết quả bằng optimistic locking và cập nhật baseline mới.
5. Nếu cloud đã đổi thêm, dừng upload, đánh dấu phiên merge là stale và yêu cầu rebase/review lại.

Không có đường code nào được ghi đè cloud một cách mù quáng.

```mermaid
flowchart TD
    A[User nhấn Sync] --> B[Flush autosave và đọc local revision L]
    B --> C[GET Cloud Project và Draft version R]
    C --> D{So với baseline B}
    D -->|Chỉ local đổi| E[PUT expectedVersion = R]
    D -->|Chỉ cloud đổi| F[remote-ahead / Update from cloud]
    D -->|Cả hai đổi| G[Tạo merge session B + L + R]
    G --> H[Auto-merge thay đổi không giao nhau]
    H --> I[User xử lý conflict còn lại]
    I --> J[Validate workflow kết quả]
    J --> K[Lưu merged result vào SQLite bằng local CAS]
    K --> M[User nhấn Sync merged workflow]
    M --> N{Cloud vẫn là R?}
    N -->|Có| O[PUT expectedVersion = R]
    N -->|Không| P[Session stale, rebase lại]
    O --> Q[Persist acknowledgement và baseline mới]
```

## 2. Đánh giá độc lập các giả định trong yêu cầu

### 2.1. Các giả định đang được đặt ra

| Giả định                                                | Đánh giá                                                                                           |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| So sánh local và cloud hiện tại là đủ                   | Chưa đủ để biết thay đổi thuộc phía nào và dễ tạo false conflict.                                  |
| Sau khi user resolve, có thể luôn ghi đè cloud hiện tại | Không an toàn nếu cloud tiếp tục đổi trong lúc màn merge đang mở.                                  |
| Một project local tương đương hoàn toàn với Cloud Draft | Hiện không đúng: cloud chỉ upload entry workflow, trong khi local có thể chứa nhiều workflow.      |
| Mọi field của Cloud Draft đều cần user merge            | Không đúng với `runtimeIr` và `validationSummary`; đây là derived artifacts.                       |
| Version/hash hiện có đủ để dựng merge                   | Không đúng: version/hash phát hiện thay đổi nhưng không cung cấp nội dung baseline để 3-way merge. |
| Diff JSON theo dòng sẽ phản ánh đúng thay đổi workflow  | Không hoàn toàn đúng: thứ tự node/edge hoặc format JSON có thể tạo diff nhiễu.                     |

### 2.2. Điểm chưa đủ bằng chứng hoặc cần chốt

- Node ID và edge ID đang là identity ổn định trong schema, nhưng chưa có contract tuyên bố ID không
  bị tái sử dụng. Merge engine phải xử lý ID collision thay vì mặc định tin rằng cùng ID luôn cùng entity.
- Backend hiện giữ một mutable ProjectDraft, không có revision history cho client lấy lại baseline cũ.
  Vì vậy Studio phải tự lưu nội dung baseline đã acknowledgement.
- Cloud payload hiện chỉ chứa entry workflow. Plan này không tự mở rộng contract để upload subflow vì
  đó là thay đổi sản phẩm và backend ngoài phạm vi conflict resolution.
- Metadata (`name`, `description`) đi qua Project API riêng. Nếu metadata cũng conflict, nó phải được
  resolve theo field hoặc giữ trạng thái blocked; merge workflow không được âm thầm chọn một phía.

### 2.3. Đề xuất thay cho cách so sánh hai bản

Sử dụng **three-way structural merge**:

- **Base:** payload cloud của lần sync/open/update thành công gần nhất.
- **Local:** immutable snapshot từ SQLite sau khi flush autosave.
- **Remote:** Cloud Draft mới nhất vừa GET.
- **Result:** workflow được auto-merge và user resolve.

So với two-way diff, cách này tự động giữ được thay đổi không giao nhau. Ví dụ: local sửa node A,
cloud sửa node B thì không cần tạo conflict; cả hai thay đổi có thể cùng xuất hiện trong Result.

## 3. Hiện trạng repository

### 3.1. Những phần có thể tái sử dụng

- `src/application/project/project-cloud.ts` đã flush/read snapshot trước sync, GET remote draft, phát
  hiện `local-ahead`, `remote-ahead`, `conflict` và PUT bằng `expectedVersion`.
- `src/application/project/cloud-project-document.ts` là boundary encode/decode Cloud Draft và có
  canonical comparison qua `draftMatchesPayload()`.
- `src/application/project/local-project.types.ts` đã có các checkpoint `baseRemoteVersion`,
  `observedRemoteVersion`, `lastSyncedLocalRevision`, `contentHash` và sync status.
- `electron/main/adapters/project/sqlite-local-project-repository.ts` đã serialize write theo project,
  dùng transaction và kiểm tra local revision khi replace từ cloud.
- `src/presentation/pages/MainWorkflowPage.tsx` đã có nút Sync, badge cloud state và action
  **Update from cloud** cho local clean.
- Repository đã có `@monaco-editor/react`, `@xyflow/react`, Radix Dialog và
  `react-resizable-panels`; không cần thêm diff library ở phase đầu.

### 3.2. Khoảng trống phải bổ sung

- SQLite chỉ lưu remote version/hash, chưa lưu payload baseline.
- `conflict` hiện chỉ là một status; không có merge session, conflict list hoặc resolved result.
- Sync hiện trả về snapshot/status, chưa trả typed transition như `merge-required`.
- Renderer chưa có route/page cho review conflict.
- Không có domain merge engine cho node, edge, field và workflow input schema.
- Không có cơ chế resume phiên merge sau khi đóng app.
- Derived artifacts có thể không còn hợp lệ sau khi merge và cần bị invalidate rõ ràng.

## 4. Phạm vi

### 4.1. Trong phạm vi

- Bound project đã có Cloud Draft và baseline.
- Conflict được phát hiện khi user chủ động nhấn Sync.
- Three-way merge entry workflow dựa trên stable node/edge ID.
- Merge `inputSchema` để không làm mất thay đổi cloud nằm ngoài graph.
- Resolve metadata `name`/`description` theo field nếu metadata cũng đổi ở hai phía.
- Auto-merge thay đổi không giao nhau.
- Màn Changes/Conflicts/Result theo phong cách GitHub.
- Lưu và resume merge session bằng SQLite.
- Save merged result về local trước, sau đó explicit Sync lên cloud.
- Optimistic locking và stale-session detection trước PUT.
- Invalidate derived artifacts sau khi source merge thay đổi.

### 4.2. Ngoài phạm vi phase đầu

- Upload toàn bộ local subflow lên Cloud Draft khi backend vẫn chỉ nhận entry workflow.
- CRDT/realtime collaboration.
- Merge runtime IR hoặc validation summary bằng tay.
- Cloud revision history hoặc rollback nhiều phiên bản trên backend.
- Force push bỏ qua `expectedVersion`.
- Tự động merge graph theo node label, position hoặc nội dung khi ID khác nhau.
- Raw JSON write không validation.

## 5. Invariants bắt buộc

1. SQLite vẫn là source of truth của working copy.
2. Autosave không gọi cloud API.
3. Sync luôn flush autosave và dùng immutable local snapshot.
4. Detect/review conflict không sửa local workflow hoặc cloud workflow.
5. Result chỉ được ghi local bằng compare-and-swap trên `local_revision`.
6. PUT chỉ dùng đúng remote version/hash đã review.
7. Remote đổi sau khi review làm session stale; không tự cập nhật `expectedVersion` rồi force push.
8. Mọi remote payload phải decode/validate trước khi lưu baseline hoặc tạo merge session.
9. Workflow merge phải qua schema validation và graph integrity validation.
10. `runtimeIr` và `validationSummary` bị invalidate khi merged source khác source hiện tại.
11. Không log workflow content, input values, token hoặc conflict field values.
12. Local workflow ngoài entry workflow không bị xóa hoặc thay đổi bởi merge cloud.

## 6. Phương án và quyết định

| Phương án                  | Ưu điểm                                              | Nhược điểm                                                      | Quyết định                  |
| -------------------------- | ---------------------------------------------------- | --------------------------------------------------------------- | --------------------------- |
| Two-way JSON diff          | Nhanh, ít schema mới                                 | Không biết nguồn thay đổi, nhiều false conflict, khó auto-merge | Không chọn làm engine chính |
| Three-way structural merge | Đúng ngữ nghĩa hơn, auto-merge được thay đổi độc lập | Cần lưu baseline và có merge rules                              | **Chọn**                    |
| Operation log/CRDT         | Tốt cho realtime và nhiều client                     | Thay đổi kiến trúc lớn, backend chưa hỗ trợ                     | Không chọn cho phase này    |

Split diff read-only được render trực tiếp trong màn **Changes** để đặt Local và Cloud song song,
highlight khác biệt theo dòng giống GitHub mà không phụ thuộc Monaco loader/CDN. Sidebar semantic theo
node/edge/property vẫn là nguồn điều hướng; line diff chỉ là cách trình bày, không phải nguồn sự thật
của merge engine.

## 7. Data model và migration

### 7.1. Migration đề xuất

Tạo migration SQL riêng. Với trạng thái repository hiện tại, tên dự kiến là:

`prisma/migration/0007_cloud_merge_conflict/migration.sql`

Nếu trước lúc triển khai đã có migration mới, dùng sequence kế tiếp thay vì giữ cứng `0007`.

### 7.2. Bảng baseline

```sql
CREATE TABLE project_cloud_draft_baselines (
  local_id TEXT PRIMARY KEY REFERENCES projects(local_id) ON DELETE CASCADE,
  remote_version INTEGER NOT NULL CHECK (remote_version >= 1),
  content_hash TEXT NOT NULL,
  editor_graph_json TEXT NOT NULL,
  input_schema_json TEXT NOT NULL,
  remote_saved_at TEXT NOT NULL,
  captured_at TEXT NOT NULL
) STRICT;
```

Baseline phải được update cùng transaction với `acknowledgeRemoteDraft`. Input của acknowledgement
phải mang theo đúng canonical payload vừa được backend chấp nhận, không đọc lại working state có thể đã
tiến sang local revision mới hơn.

### 7.3. Bảng merge session

```sql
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
  conflicts_json TEXT NOT NULL,
  decisions_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX project_merge_sessions_one_active
  ON project_merge_sessions (local_id)
  WHERE status IN ('open', 'ready', 'saved-local', 'syncing', 'stale');
```

Ghi chú triển khai:

- Partial unique index đảm bảo chỉ một active session trên mỗi project nhưng vẫn cho phép giữ nhiều
  completed/cancelled session nếu retention policy yêu cầu.
- `base_payload_json` nullable để hỗ trợ project cũ chưa có content baseline.
- Payload session chỉ gồm authoring source cần merge: `editorGraph`, `inputSchema` và metadata fields;
  không nhúng access token, runtime IR hoặc validation summary.
- Chỉ giữ một active session trên mỗi project. Completed/cancelled session có thể xóa ngay hoặc dọn
  theo retention ngắn; không để database tăng không giới hạn.
- Migration phải đi qua backup/recovery mechanism hiện có và có integration test bằng `node:sqlite`.

### 7.4. Backfill cho project đã sync trước feature

Không thể dựng content baseline từ version/hash cũ. Khi project chưa có baseline:

- Nếu local canonical payload giống remote: ghi remote làm baseline và kết thúc `synced`.
- Nếu local khác remote: tạo **unbased merge session**. UI ghi rõ không xác định được bên nào đã thay đổi
  từ baseline; không auto-merge những khác biệt này ngoài các phần giống hệt.
- Không lấy local hoặc remote làm base một cách ngầm định vì sẽ thiên vị một phía và có thể mất dữ liệu.

## 8. Domain model

### 8.1. Types đề xuất

```ts
type MergeSide = 'base' | 'local' | 'remote';
type ConflictKind =
  'both-modified' | 'delete-vs-modify' | 'id-collision' | 'entry-node' | 'integrity' | 'unbased';

interface WorkflowMergeConflict {
  id: string;
  entityType: 'workflow' | 'node' | 'edge' | 'input' | 'metadata';
  entityId: string;
  path: string;
  kind: ConflictKind;
  base: JsonValue | undefined;
  local: JsonValue | undefined;
  remote: JsonValue | undefined;
  resolution: 'local' | 'remote' | 'custom' | null;
}
```

IPC DTO không nhất thiết gửi mọi raw value nếu payload lớn. Main process có thể trả summary + conflict
IDs và cung cấp detail theo section. Renderer không được tự khai báo remote version/hash khi submit.

### 8.2. Canonicalization

Trước diff:

1. Decode remote qua `decodeCloudProject()`/workflow schema hiện có.
2. Encode local qua `createCloudDraftPayload()` boundary hiện có.
3. Bỏ `expectedVersion` khỏi content được merge.
4. Map `nodes` và `edges` theo `id`; không diff theo array index.
5. Sort object keys khi hash/compare.
6. Giữ array order ở các field mà order có nghĩa; với collection node/edge, presentation order không tạo
   change nếu entity content không đổi.

### 8.3. Merge rules

Áp dụng rule chuẩn cho từng scalar/object path:

| Base → Local   | Base → Remote  | Kết quả       |
| -------------- | -------------- | ------------- |
| Không đổi      | Không đổi      | Base          |
| Đổi            | Không đổi      | Local         |
| Không đổi      | Đổi            | Remote        |
| Đổi giống nhau | Đổi giống nhau | Giá trị chung |
| Đổi khác nhau  | Đổi khác nhau  | Conflict      |

Entity rules:

- Base entity bị xóa ở một phía, phía còn lại không đổi: chấp nhận delete.
- Base entity bị xóa ở một phía và sửa ở phía kia: `delete-vs-modify` conflict.
- Entity mới chỉ có một phía: chấp nhận addition.
- Hai phía thêm cùng ID và canonical content giống nhau: giữ một entity.
- Hai phía thêm cùng ID nhưng content khác: `id-collision` conflict.
- Hai phía cùng xóa: entity biến mất, không conflict.
- `entryNodeId` đổi khác nhau ở hai phía: `entry-node` conflict.

Recursive field merge áp dụng cho:

- Node: `type`, `config`, `bindings`, `errorPolicy`, `editor`, `timeoutMs`, `retryPolicy`.
- Edge: `sourceNodeId`, `sourcePort`, `targetNodeId`.
- Workflow: `schemaVersion`, `entryNodeId`.
- Input schema: object property path; array không có stable key được coi là atomic ở phase đầu.
- Metadata: `name` và `description` theo field; normalization/uniqueness vẫn được kiểm tra riêng.

Không match node theo name/type/position khi ID khác nhau. Heuristic đó có thể ghép nhầm hai node có
cùng loại nhưng ý nghĩa khác nhau.

### 8.4. Cross-entity integrity

Sau structural merge, chạy post-merge validation:

- Node ID và edge ID unique.
- `entryNodeId` tồn tại.
- Mọi edge source/target đều tham chiếu node tồn tại.
- `sourcePort` hợp lệ theo contract/catalog khả dụng.
- Workflow schema parse thành công.
- Domain validator không phát hiện graph invariant bị phá vỡ.

Hai thay đổi độc lập ở cấp field vẫn có thể tạo lỗi kết hợp. Ví dụ cloud thêm edge vào node mà local
xóa node đó. Trường hợp này sinh conflict `integrity`, không được coi là auto-merge thành công.

### 8.5. Derived artifacts

Khi `editorGraph` hoặc `inputSchema` của Result khác local source:

- `runtimeIr = null`.
- `validationSummary = {}`.
- `runtimeIrSourceRevision = null`.
- `validationSourceRevision = null`.
- `runtimeIrWorkflowPath = null`.
- Tăng `sourceRevision` theo repository rule hiện có.

Sau merge, user có thể validate/compile lại. Không chọn runtime IR của local hoặc remote bằng nút
**Use this side** vì IR có thể không còn khớp Result.

## 9. Merge coordinator và sync flow

### 9.1. Prepare merge khi nhấn Sync

1. Serialize action theo `local_id`.
2. Renderer flush pending node configuration và autosave.
3. Main process đọc immutable local snapshot revision L.
4. GET remote Project/Draft và decode toàn bộ response.
5. Đọc baseline B từ SQLite.
6. Nếu remote và baseline không đổi: giữ repeated-sync flow hiện tại.
7. Nếu chỉ remote đổi và local clean: giữ `remote-ahead` flow hiện tại.
8. Nếu local và remote cùng đổi: chạy merge engine và persist session.
9. Trả typed result `merge-required` kèm session summary; không dùng exception text để điều hướng UI.

Kết quả application API nên là discriminated union:

```ts
type SyncProjectResult =
  | { kind: 'synced'; snapshot: LocalProjectSnapshot }
  | { kind: 'remote-ahead'; snapshot: LocalProjectSnapshot }
  | { kind: 'merge-required'; session: MergeSessionSummary }
  | { kind: 'blocked'; code: CloudProjectErrorCode; message: string };
```

### 9.2. Resolve và save local

1. User chọn Local/Cloud hoặc custom edit cho từng conflict.
2. Mỗi decision cập nhật Result deterministically; không mutate source snapshots.
3. Khi còn unresolved conflict, nút save/sync bị disable.
4. Validate Result sau mỗi decision theo debounce và bắt buộc validate đồng bộ trước commit.
5. `saveMergedLocally(sessionId)` mở transaction và kiểm tra:
   - session còn active;
   - local revision vẫn bằng L;
   - remote binding vẫn đúng;
   - Result parse hợp lệ.
6. Ghi entry workflow + input schema + metadata decisions vào SQLite.
7. Giữ các local workflow khác nguyên trạng.
8. Đánh dấu session `saved-local`, lưu revision M mới và sync status `local-ahead`.

Nếu local đã đổi từ L sang L+1 bởi một editor/window khác, không ghi Result. Session chuyển `stale`
và yêu cầu user rebase lên local mới.

### 9.3. Sync merged workflow

1. Đọc session và immutable merged local revision M.
2. GET remote Project/Draft lần cuối.
3. So sánh cả `remote_version` và `content_hash` với snapshot R đã review.
4. Nếu khác: không PUT; chuyển session `stale`, tạo/rebase session mới với remote mới.
5. Nếu giống: sync metadata đã resolve bằng API riêng.
6. PUT Draft với `expectedVersion = R.version` và payload từ revision M.
7. Kiểm tra acknowledgement version/hash như repeated sync hiện tại.
8. Trong transaction:
   - acknowledge remote draft cho revision M;
   - ghi exact accepted payload thành baseline mới;
   - update metadata baseline;
   - đánh dấu session `completed`;
   - đặt status `synced`, hoặc `local-ahead` nếu local đã tiến tiếp trong lúc request chạy.

Nếu PUT thành công nhưng local acknowledgement thất bại, retry dùng cùng payload/version checkpoint.
Backend same-content behavior phải được giữ; không dựng version mới ở client.

### 9.4. Cancel/close/restart

- **Cancel:** không sửa local/cloud; session chuyển `cancelled` hoặc giữ `open` nếu user chọn resume later.
- **App restart:** project badge hiển thị `conflict`; action **Resume merge** mở session đã persist.
- **Offline:** session vẫn review được từ ba snapshot đã lưu, nhưng Sync merged bị disable.
- **Logout/account switch:** không cho account khác xem session; repository query luôn scope qua project/account.
- **Remote archived/permission revoked:** giữ Result local, block upload bằng typed error.

## 10. UX — màn hình so sánh thay đổi

### 10.1. Hình thức

Dùng full-screen route/page thay vì dialog nhỏ vì cần xem graph, field diff và Result cùng lúc.

Route đề xuất:

`/projects/:localId/merge/:sessionId`

Header:

- Project name.
- `Base cloud vB`.
- `Local revision L`.
- `Cloud vR`.
- Số auto-merged changes.
- Số unresolved conflicts.
- Badge `Open`, `Ready`, `Saved locally`, `Stale`.

Desktop layout:

```text
+--------------------------------------------------------------------------------+
| Project / Resolve sync conflicts    Base v4 | Local r18 | Cloud v6 | 2 conflicts|
+----------------------+---------------------------------------------------------+
| Changed items        | Local              | Cloud             | Result          |
|                      |                    |                   |                 |
| Workflow             | node.login         | node.login        | node.login      |
|  + 2 nodes           | timeout: 10s       | timeout: 30s      | [Choose/Edit]   |
|  ~ 3 nodes           |                    |                   |                 |
|  - 1 edge            | [Use local]        | [Use cloud]       | Validation      |
| Inputs               |                                           preview       |
| Project details      |                                                         |
+----------------------+---------------------------------------------------------+
| Cancel / Resume later       2 unresolved       Save merged locally / Sync merge|
+--------------------------------------------------------------------------------+
```

### 10.2. Navigation và grouping

Sidebar group theo:

- Project details.
- Workflow settings.
- Nodes: Added / Modified / Deleted.
- Edges: Added / Modified / Deleted.
- Workflow inputs.
- Integrity conflicts.

Mỗi item có badge:

- Green: added.
- Red: deleted.
- Yellow: modified.
- Purple: conflict.
- Gray: auto-merged.

Filters: **All changes**, **Conflicts only**, **Auto-merged**, search theo node name/ID/type.

### 10.3. Views

1. **Changes** — Local và Cloud đặt song song bằng split diff read-only, resolve theo field/entity.
2. **Graph preview** — hai graph Local/Cloud đặt song song bằng React Flow, highlight conflict.

Không dùng line diff làm nguồn sự thật. Node/edge arrays phải được diff theo ID để reorder không xuất hiện
như delete + add hàng loạt.

### 10.4. Resolution actions

- **Use local** cho conflict hiện tại.
- **Use cloud** cho conflict hiện tại.
- **Edit result** cho scalar/config/binding bằng editor phù hợp.
- **Keep node / Delete node** cho delete-vs-modify.
- **Rename generated ID** chỉ cho ID collision và phải cập nhật references trong Result atomically.
- **Use local for all in section** và **Use cloud for all in section** phải có confirmation, không áp dụng
  ngầm cho integrity conflict.
- **Reset decision** quay lại unresolved.

Không cung cấp một nút **Force overwrite cloud** bỏ qua review/version guard.

### 10.5. Button states

- `Save merged locally`: enabled khi zero unresolved conflict và Result hợp lệ.
- `Sync merged workflow`: enabled sau save local, online, session chưa stale và không có local save lỗi.
- Khi remote đổi trong lúc mở màn hình: banner blocking **Cloud changed again — Rebase required**.
- Đóng màn hình khi còn decision chưa persist: confirm Resume later/Discard decisions/Stay.

### 10.6. Accessibility

- Tất cả change/conflict có text label, không chỉ dùng màu.
- Keyboard navigation qua changed items và resolution actions.
- Focus được giữ tại conflict kế tiếp sau khi resolve.
- Diff panes có heading và accessible description.
- Không bắt buộc drag/drop để resolve.

## 11. API, IPC và file-level plan

### 11.1. Domain/Application

Tạo mới:

- `src/domain/project/workflow-three-way-merge.ts`
- `src/domain/project/workflow-merge.types.ts`
- `src/domain/project/workflow-merge-validation.ts`
- `src/application/project/project-merge.ts`
- `src/application/project/project-merge.types.ts`

Sửa:

- `src/application/project/project-cloud.ts`
- `src/application/project/project-cloud.types.ts`
- `src/application/project/local-project.types.ts`
- `src/application/project/cloud-project-document.ts`

Trách nhiệm:

- Domain merge engine thuần, deterministic, không phụ thuộc Electron/network/UI.
- Application coordinator sở hữu session lifecycle và sync CAS.
- Cloud document boundary sở hữu canonical authoring payload.
- Repository sở hữu atomic baseline/session/local writes.

### 11.2. Electron Main và persistence

Tạo/sửa:

- `prisma/migration/<next>_cloud_merge_conflict/migration.sql`
- `electron/main/adapters/project/sqlite-local-project-repository.ts`
- `electron/main/adapters/project/sqlite-project-merge-repository.ts` nếu tách repository.
- `electron/shared/channels.ts`
- `electron/main/ipc/register-cloud-project-handlers.ts`
- preload/studio host API tương ứng.

IPC đề xuất:

- `cloudProjectPrepareSync(localId)` hoặc mở rộng `cloudProjectSync` trả union.
- `cloudProjectMergeGet(sessionId)`.
- `cloudProjectMergeResolve({ sessionId, conflictId, decision })`.
- `cloudProjectMergeSaveLocal(sessionId)`.
- `cloudProjectMergeSync(sessionId)`.
- `cloudProjectMergeCancel(sessionId)`.

Mọi IPC input phải runtime-validate, kiểm tra trusted sender và không cho renderer gửi tùy ý
`expectedVersion`, `remoteProjectId` hoặc account scope.

### 11.3. Renderer

Tạo mới:

- `src/presentation/pages/ProjectMergePage.tsx`
- `src/presentation/features/project-merge/MergeSidebar.tsx`
- `src/presentation/features/project-merge/MergeChangeView.tsx`
- `src/presentation/features/project-merge/MergeGraphPreview.tsx`
- `src/presentation/stores/project-merge-store.ts`

Sửa:

- Router để thêm merge route.
- `src/presentation/stores/project-store.ts` để xử lý typed `merge-required`.
- `src/presentation/pages/MainWorkflowPage.tsx` để mở/resume merge và hiển thị status.
- Project Home/Recent Projects để có action **Resume merge**.

Không copy business merge rules vào Zustand. Renderer chỉ quản lý selection, filter, layout và gửi
resolution command.

## 12. State machine

```mermaid
stateDiagram-v2
    [*] --> Open: conflict detected
    Open --> Open: save decision
    Open --> Ready: all conflicts resolved + valid
    Ready --> Open: reset decision / validation fails
    Ready --> SavedLocal: local CAS commit
    Open --> Stale: local or remote changed
    Ready --> Stale: local or remote changed
    SavedLocal --> Syncing: user presses Sync merged workflow
    Syncing --> Completed: PUT + acknowledgement persisted
    Syncing --> Stale: remote version/hash changed
    Syncing --> SavedLocal: retryable network failure
    Open --> Cancelled: discard session
    Ready --> Cancelled: discard session
    Completed --> [*]
    Cancelled --> [*]
```

Cloud Sync status vẫn giữ các state hiện tại. Merge session status là state machine riêng; không nhồi
mọi intermediate UI state vào `project_draft_state.sync_status`.

## 13. Error handling

| Tình huống                        | Hành vi                                                                    |
| --------------------------------- | -------------------------------------------------------------------------- |
| Remote schema unsupported/corrupt | Không tạo Result; giữ local; typed blocking error.                         |
| Không có baseline content         | Tạo unbased session, không giả auto-merge.                                 |
| Local đổi trong lúc resolve       | Session stale; không save Result.                                          |
| Remote đổi trong lúc resolve      | Session stale khi preflight; không PUT.                                    |
| Network mất sau PUT               | Giữ exact payload/checkpoint để retry same-content.                        |
| SQLite commit fail sau PUT        | Báo local acknowledgement failure; retry/reconcile, không tạo payload mới. |
| Workflow Result invalid           | Hiển thị diagnostics; disable save/sync.                                   |
| Project archived/forbidden        | Giữ merged local; block upload.                                            |
| Duplicate metadata name           | Resolve/rename trước metadata sync.                                        |
| App crash                         | Resume session từ SQLite; source snapshots không mất.                      |

## 14. Testing plan

### 14.1. Unit — merge engine

- Local-only change, remote-only change, same change hai phía.
- Hai phía sửa khác nhau cùng scalar/path.
- Recursive merge `config` và `bindings` ở path khác nhau.
- Node add/add same ID identical và different.
- Node delete/delete, delete/unchanged, delete/modify.
- Edge add/delete/modify và dangling reference.
- Hai phía đổi `entryNodeId`.
- Array reorder node/edge không tạo false change.
- Input schema object merge và atomic-array conflict.
- Metadata field merge.
- Determinism: cùng input luôn cho cùng Result/conflict IDs.
- Không mutate Base/Local/Remote input objects.
- Payload gần backend size limit.

### 14.2. Repository/migration integration

- Migrate DB version hiện tại lên version mới, backup vẫn hoạt động.
- Baseline acknowledgement atomic với remote checkpoint.
- Session persist/reload sau restart.
- Chỉ một active session/project.
- Local CAS reject revision mới hơn.
- Transaction rollback không để half-merged workflow.
- Cleanup completed/cancelled session không xóa baseline/project.
- Account isolation.

### 14.3. Application sync integration

- Remote unchanged + local ahead vẫn sync như hiện tại.
- Remote ahead + local clean vẫn dùng explicit Update from cloud.
- Local + remote changed trả `merge-required`, không PUT.
- Auto-merge zero conflict vẫn yêu cầu user review/confirm trước upload.
- Remote đổi sau session creation làm stale.
- Local đổi sau session creation làm stale.
- PUT version conflict ở preflight/request race không force retry bằng version mới.
- Lost response và same-content reconciliation.
- Edit local tiếp trong lúc merged PUT chạy kết thúc ở `local-ahead`.
- Derived artifacts bị invalidated đúng source revision.
- Local subflows không bị thay đổi.

### 14.4. UI/component

- Render added/modified/deleted/conflict groups.
- Filter/search và keyboard navigation.
- Use local/use cloud/reset/custom edit.
- Unresolved count và validation status.
- Button enable/disable theo session state.
- Stale banner và resume after reload.
- Split Local/Cloud diff read-only trong Changes view.
- Graph preview highlight đúng entity.

### 14.5. E2E desktop/staging

1. Device A sync version 1.
2. Device A sửa node A local nhưng chưa sync.
3. Device B sửa node B và sync version 2.
4. Device A nhấn Sync, thấy hai change và zero manual conflict sau auto-merge.
5. Device A review, save local và sync version 3.
6. GET cloud xác nhận version 3 chứa cả thay đổi A và B.
7. Lặp lại với hai thiết bị cùng sửa một property để bắt buộc manual resolution.
8. Lặp lại khi Device B sync thêm trong lúc Device A đang resolve; Device A phải bị stale, không overwrite.

Chạy quality gates:

- Targeted unit/integration tests.
- `npm run format:check`.
- `npm run lint`.
- `npm run typecheck`.
- `npm run build:desktop`.
- Packaging smoke trên target OS.

## 15. Phases triển khai

### Phase 0 — Contract và fixtures

**Mục tiêu:** khóa phạm vi entry workflow, field merge rules, baseline contract và typed sync result.

**Deliverables:** types, fixtures Base/Local/Remote, decision log và acceptance matrix.

**Exit criteria:** mọi rule trong mục 8 có example/test case trước khi nối UI.

### Phase 1 — Baseline persistence

**Mục tiêu:** lưu exact accepted authoring payload sau mọi cloud open/update/sync acknowledgement.

**Deliverables:** migration, repository API, backfill/unbased behavior, SQLite tests.

**Exit criteria:** restart không mất base; project cũ không bị gán base sai.

### Phase 2 — Pure three-way merge engine

**Mục tiêu:** deterministic structural merge và post-merge integrity validation.

**Deliverables:** domain engine, conflict model, exhaustive unit tests.

**Exit criteria:** engine không phụ thuộc Electron/UI/network và không mutate input.

### Phase 3 — Merge session coordinator

**Mục tiêu:** detect conflict, persist/resume decisions, save Result bằng local CAS.

**Deliverables:** application use cases, session repository, state machine tests.

**Exit criteria:** crash/restart và local concurrent edit đều an toàn.

### Phase 4 — IPC và renderer store

**Mục tiêu:** typed end-to-end contract giữa renderer và Main.

**Deliverables:** channels, validation, host client, discriminated sync result, store tests.

**Exit criteria:** renderer không thể force remote version/account/binding.

### Phase 5 — Merge UI

**Mục tiêu:** màn Changes và Graph Preview đều so sánh Local/Cloud song song, kèm resolution controls và validation feedback.

Changes dùng split diff có line number và một gutter hành động ở giữa. Cột trái là Result đang review: mặc định hiển thị Local, khi chọn Cloud thì chuyển sang Cloud và diff biến mất, còn Reset khôi phục Local gốc. Mũi tên Cloud → Result xuất hiện tại khác biệt đầu tiên, nhưng quyết định hiện áp dụng cho toàn conflict vì merge session chưa có hunk-level decision model; không lặp mũi tên ở mọi hunk để tránh tạo cảm giác sai rằng hệ thống hỗ trợ apply từng hunk. Sau khi resolve, UI giữ nguyên conflict đang chọn để user xác nhận Result thay vì tự nhảy sang conflict kế tiếp. Graph Preview dùng compact read-only nodes, giữ vị trí workflow, tô node/edge khác nhau và dùng cùng theme tokens với editor ở cả Light/Dark mode.

**Deliverables:** full-screen page, sidebar, panes, responsive desktop layout, accessibility tests.

**Exit criteria:** user resolve được mọi conflict kind mà không sửa raw SQLite/JSON.

### Phase 6 — Guarded merged sync

**Mục tiêu:** recheck remote, PUT đúng reviewed version và persist acknowledgement/baseline atomic.

**Deliverables:** preflight, stale/rebase flow, lost-response recovery, integration tests.

**Exit criteria:** không có đường overwrite cloud nếu remote đã đổi sau review.

### Phase 7 — Hardening và rollout

**Mục tiêu:** telemetry an toàn, cleanup, E2E nhiều thiết bị, feature flag và release evidence.

**Deliverables:** structured events không chứa content, metrics, desktop/staging E2E, docs/help copy.

**Exit criteria:** acceptance criteria mục 16 có bằng chứng test; rollback không xóa local/baseline.

## 16. Acceptance criteria

- Nhấn Sync luôn so sánh durable local snapshot với remote mới nhất.
- Khi hai phía đổi từ cùng baseline, Studio tạo merge session và không PUT.
- Thay đổi không giao nhau được auto-merge theo ID/path.
- Thay đổi giao nhau hiển thị rõ Base/Local/Cloud/Result.
- User có thể Use local, Use cloud hoặc custom edit cho từng conflict.
- Không thể save/sync khi còn unresolved conflict hoặc Result invalid.
- Save merged local không sửa cloud.
- Sync merged chỉ thành công khi remote version/hash vẫn đúng bản đã review.
- Remote đổi thêm làm session stale thay vì bị ghi đè.
- PUT thành công cập nhật baseline bằng exact accepted payload.
- App restart có thể Resume merge.
- `runtimeIr`/validation cũ không được tái sử dụng cho source đã merge.
- Local subflows không bị mất khi merge entry workflow.
- Không có workflow content/token trong log hoặc telemetry.
- Existing first sync, repeated sync và Update from cloud không regression.

## 17. Quyết định mặc định đề xuất

Để có thể triển khai mà không chờ thêm product decision, dùng các mặc định sau:

1. Three-way structural merge là engine chính.
2. Màn merge là full-screen route, không phải modal.
3. Changes view là mặc định; split diff hiển thị Local/Cloud song song nhưng merge engine semantic vẫn là nguồn sự thật.
4. Auto-merged result vẫn cần user review và explicit Sync.
5. Input schema được merge; runtime/validation artifacts bị regenerate.
6. Metadata conflict được resolve theo field trên cùng màn hình.
7. Không force push; remote đổi thêm luôn yêu cầu rebase.
8. Chỉ entry workflow thuộc cloud merge scope cho đến khi cloud contract hỗ trợ multi-workflow.

## 18. Definition of Done

Feature chỉ được coi là hoàn thành khi:

- Migration, baseline, merge engine, session coordinator, IPC và UI đều đã triển khai.
- Mọi acceptance criterion có automated test hoặc staging evidence phù hợp.
- Có E2E chứng minh hai thiết bị sửa khác node được hợp nhất và cùng field tạo conflict.
- Có E2E chứng minh remote đổi trong lúc resolve không bị ghi đè.
- Existing local autosave/cloud sync tests vẫn pass.
- Desktop build và target packaging smoke pass.
- Documentation giải thích rõ **Save merged locally** khác **Sync merged workflow**.
