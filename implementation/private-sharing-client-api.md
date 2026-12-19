# Bản dùng thử riêng tư — tài liệu ghép nối cho Studio và Launcher

Sáu route cho Studio, bốn route cho Launcher. Hai trong bốn route của Launcher cũng mở cho
publisher, vì họ xem và tải bản dùng thử của chính mình bằng chính Launcher.

Cập nhật: 2026-12-16. Nguồn: `specs/017-private-beta-share/`.

## 0. Ai đọc phần nào

| Mục | Studio | Launcher | Ghi chú |
| --- | :---: | :---: | --- |
| 1. Tổng quan | ✅ | ✅ | envelope, hai kênh, ba thứ dễ sai |
| 2. Dựng bản dùng thử | ✅ | — | nút Build và màn theo dõi tiến độ |
| 3. Mời và quản lý quyền | ✅ | — | mời, huỷ, xem ai giữ quyền, thu hồi |
| 4. Nhận lời mời | — | ✅ | hộp lời mời, chấp nhận, thư viện, tải gói |
| 5. Thư gửi publisher | 📖 | — | backend tự gửi; đọc để biết Studio **không** cần làm gì |
| 6. Quyền truy cập | ✅ | ✅ | vì sao gặp `403` trơn |

**Hai route Launcher mà publisher cũng dùng.** `GET /launcher/beta-products` (4.3) và
`GET /products/:productId/beta/package-download` (4.4) cấp cho **cả** PUBLISHER lẫn CUSTOMER:
một publisher mở Launcher sẽ thấy và tải được bản dùng thử của chính mình qua quan hệ sở hữu
(`accessSource: "OWNER"`), không cần tự mời. Studio **không** gọi hai route này — Studio theo
dõi bản dùng thử qua mục 2.2.

Nói ngắn: **Studio là nơi tạo ra bản dùng thử và quyết ai được dùng. Launcher là nơi nhận và
chạy nó.** Không route nào dùng chung giữa hai bên ngoài hai cái vừa nêu.

---

## 1. Tổng quan

| | |
| --- | --- |
| Base URL (production) | `https://api.a2matex.com/api/v1` |
| Base URL (local) | `http://localhost:9999/api/v1` |
| Authorization | `Authorization: Bearer <accessToken>` cho **mọi** route dưới đây |
| Swagger | `<base>/docs` |

Envelope giống phần còn lại của API:

```json
{ "data": {}, "statusCode": 200 }
```

Lỗi không có `data`:

```json
{ "statusCode": 404, "message": "Error.InvitationNotFound" }
```

Lỗi validate (422) thì `message` là mảng:

```json
{ "statusCode": 422, "message": [{ "message": "Unrecognized key: \"projectId\"", "path": "" }] }
```

### Hai kênh, không trộn

Một sản phẩm có thể có **hai con trỏ độc lập**:

| | `currentReleaseId` | `betaReleaseId` |
| --- | --- | --- |
| Ai thấy | khách đã mua | người được mời + chủ sở hữu |
| Duyệt | admin duyệt thủ công | tự chấp nhận sau khi quét sạch |
| Quyền | `channel = PUBLIC` | `channel = PRIVATE` |

Một người có thể giữ **cả hai** trên cùng sản phẩm. Thư viện công khai
(`GET /launcher/products`) **không bao giờ** trả bản dùng thử, và ngược lại.

### Ba thứ dễ sai nhất

1. **Mọi thân yêu cầu đều** `.strict()`**.** Gửi thừa một khoá là `422` kèm tên khoá, không bị

   bỏ qua lặng lẽ. Đặc biệt: `POST /projects/:projectId/beta/build` nhận `projectId` ở
    **đường dẫn**, gửi thêm trong thân sẽ bị từ chối.
2. **Phân biệt "chưa có" và "không phải của bạn" đều trả** `404`**.** Có chủ đích: `403` sẽ xác

   nhận bản ghi đó tồn tại.
3. **Tải gói beta có route riêng**, không dùng `/products/:id/package-download` (đường đó chỉ

   kiểm quyền `PUBLIC`).

---

## 2. Studio — dựng bản dùng thử

### 2.1 Tạo lượt dựng

```http
POST /projects/:projectId/beta/build
```

```jsonc
{
  "sourceDraftVersion": 7,
  "changelog": "Sửa bước đăng nhập"   // không bắt buộc, mặc định "Beta build", tối đa 2000 ký tự
}
```

`202` → `{ "id": "<submissionId>" }`. Lượt dựng chạy trên hàng đợi; dùng `id` để theo dõi ở
mục 2.2.

Server tự điền phiên bản `0.0.1-beta.<N>` với `N` là số hiệu submission của sản phẩm — nên
số **có thể nhảy cách** nếu một lượt dựng trước đó trượt. Đó là hành vi đúng, không phải lỗi.

| Mã | Khi nào |
| --- | --- |
| `404 Error.ProjectNotFound` | project không tồn tại, hoặc không thuộc publisher đang gọi |
| `409 Error.PrivateBuildAlreadyRunning` | đã có một lượt dựng riêng tư đang chạy cho sản phẩm này |
| `409 Error.WorkflowRevisionDraftVersionConflict` | `sourceDraftVersion` không khớp bản nháp hiện tại; `details.currentVersion` cho số đúng |
| `422` | thân sai — thiếu `sourceDraftVersion`, sai kiểu, hoặc thừa khoá |

Một bản nháp có thể dựng **đồng thời** bản riêng tư và nộp bản công khai: hai kênh không
tranh nhau slot.

### 2.2 Theo dõi tiến độ

```http
GET /projects/:projectId/beta
```

```jsonc
{
  "currentBeta": {                 // null nếu chưa có bản nào phát hành
    "releaseId": "uuid",
    "version": "0.0.1-beta.3",
    "packageHash": "<64 hex>",     // có thể null nếu đang dựng
    "publishedAt": "2026-12-16T10:00:00.000Z"
  },
  "activeBuild": {                 // null khi KHÔNG có lượt nào đang chạy
    "submissionId": "uuid",
    "status": "PENDING_SCAN | READY_FOR_REVIEW | APPROVED",
    "scanStatus": "QUEUED | RUNNING | PASSED",
    "createdAt": "2026-12-16T09:58:00.000Z"
  },
  "buildFailure": {                // đóng gói hỏng SAU khi quét sạch
    "submissionId": "uuid",
    "code": "FAILED"               // có thể null
  },
  "lastFailure": {                 // workflow sai — quét không qua
    "submissionId": "uuid",
    "scanStatus": "FAILED_VALIDATION | FAILED_COMPILATION | ERROR",
    "findings": [
      { "code": "E_NODE", "severity": "ERROR", "message": "...", "nodeId": "...", "details": {} }
    ]
  }
}
```

`activeBuild` **và** `buildFailure` **nói hai chuyện khác nhau**, Studio nên hiển thị khác nhau:

| Trạng thái | Ý nghĩa | Nút Build |
| --- | --- | --- |
| `activeBuild != null` | đang quét hoặc đang đóng gói | vô hiệu |
| `lastFailure != null` | **workflow sai** — hiện `findings`, bảo người dùng sửa | bật |
| `buildFailure != null` | **đóng gói hỏng**, workflow không sao — bảo thử lại | bật |
| cả ba `null` | rảnh | bật |

`activeBuild` tắt ngay khi bản phát hành chuyển khỏi `BUILDING`, nên nó **không** quay vòng
mãi sau một lượt dựng xong.

`findings` được trả **nguyên văn** như trình quét ghi, để Studio đối chiếu được với màn
validate tại chỗ.

| Mã | Khi nào |
| --- | --- |
| `404 Error.ProjectNotFound` | project không tồn tại **hoặc** chưa từng dựng beta **hoặc** không phải của bạn |

---

## 3. Studio — mời và quản lý quyền

### 3.1 Gửi lời mời

```http
POST /products/:productId/invitations
```

```jsonc
{
  "email": "tester@example.com",
  "startsAt": "2026-12-16T00:00:00+07:00",   // ISO 8601 CÓ offset
  "expiresAt": "2027-01-16T00:00:00+07:00"
}
```

`200` (không phải `201`: mời trùng trả lại lời mời đang treo, không tạo bản ghi thứ hai):

```jsonc
{
  "id": "uuid",
  "status": "PENDING",
  "receiver": { "username": "nguoinhan" },   // KHÔNG trả email
  "startsAt": "...", "expiresAt": "...", "createdAt": "..."
}
```

Hai mốc thời gian là **tuyệt đối**, chốt lúc gửi. Người nhận chấp nhận muộn thì mất phần thời
gian đã trôi — đánh đổi để publisher thấy đúng ngày kết thúc.

| Mã | Khi nào |
| --- | --- |
| `404 Error.ProductNotFound` | sản phẩm không tồn tại hoặc không phải của bạn |
| `422 Error.InvitationReceiverNotFound` | địa chỉ thư chưa có tài khoản |
| `422 Error.InvitationReceiverNotCustomer` | có tài khoản nhưng không phải khách hàng đang hoạt động |
| `422 Error.InvitationSelfNotAllowed` | tự mời chính mình — chủ sở hữu đã có đường riêng |
| `422 Error.InvitationNoBetaRelease` | sản phẩm chưa có bản dùng thử nào |
| `422 Error.InvitationPeriodInvalid` | `expiresAt` ≤ `startsAt`, hoặc đã nằm trong quá khứ |
| `409 Error.InvitationRateLimitExceeded` | quá 20 lời mời trong 1 giờ cho mỗi publisher |

Bốn mã `422` phân biệt rõ để publisher biết sửa gì. Chúng chỉ đến được sau khi **quyền sở
hữu sản phẩm đã được xác minh**, nên không dùng route này để dò tài khoản được.

### 3.2 Huỷ lời mời chưa ai bấm

```http
DELETE /invitations/:invitationId
```

`204`, không thân. Huỷ lần hai cũng `204` — bấm lại không phải lỗi. 

| Mã | Khi nào |
| --- | --- |
| `404 Error.InvitationNotFound` | không tồn tại, hoặc không thuộc sản phẩm của bạn |
| `409 Error.InvitationAlreadyAccepted` | đã được chấp nhận — dùng route thu hồi ở 3.4 |

### 3.3 Xem ai đang giữ quyền

```http
GET /products/:productId/private-entitlements?page=1&limit=10
```

```jsonc
{
  "items": [{
    "entitlementId": "uuid",
    "customer": { "username": "nguoinhan" },
    "status": "ACTIVE | REVOKED",
    "startsAt": "...", "expiresAt": "..."     // expiresAt có thể null
  }],
  "totalItems": 1, "page": 1, "limit": 10, "totalPages": 1
}
```

**Chỉ** trả quyền dùng thử. Quyền đã mua của cùng người trên cùng sản phẩm **không** xuất
hiện ở đây, và quyền truy cập của chính chủ sở hữu cũng không.

### 3.4 Thu hồi quyền

```http
DELETE /products/:productId/private-entitlements/:entitlementId
```

```jsonc
{ "reason": "Đợt dùng thử kết thúc" }   // bắt buộc, 1–500 ký tự, ghi vào vết kiểm toán
```

`204`.

| Mã | Khi nào |
| --- | --- |
| `404 Error.PrivateEntitlementNotFound` | không tồn tại, không thuộc sản phẩm của bạn, **hoặc không phải quyền dùng thử** |
| `409 Error.PrivateEntitlementAlreadyRevoked` | đã thu hồi trước đó |
| `422` | thiếu `reason` |

Thu hồi **không ngắt phiên đang chạy** — phiếu đã cấp sống tới khi hết hạn tự nhiên. Nó chặn
phiên **mới**, chặn tải gói, và gỡ sản phẩm khỏi thư viện beta của người đó ngay.

Mời lại người đã bị thu hồi thì **dùng lại chính dòng quyền cũ**, `entitlementId` không đổi.

---

## 4. Launcher — nhận lời mời

### 4.1 Danh sách lời mời đang chờ

```http
GET /invitations/me?page=1&limit=10
```

```jsonc
{
  "items": [{
    "id": "uuid",
    "sender": { "username": "publisher01", "displayName": "Studio ABC" },
    "product": { "id": "uuid", "name": "Trợ lý đặt lịch" },   // name có thể null
    "startsAt": "...", "expiresAt": "...", "createdAt": "..."
  }],
  "totalItems": 1, "page": 1, "limit": 10, "totalPages": 1
}
```

Chỉ lời mời `PENDING`. Đã chấp nhận hoặc đã huỷ thì biến mất khỏi đây.

### 4.2 Chấp nhận

```http
POST /invitations/:invitationId/accept
```

`200`:

```jsonc
{
  "entitlementId": "uuid",
  "productId": "uuid",
  "channel": "PRIVATE",
  "startsAt": "...", "expiresAt": "..."
}
```

Chấp nhận lần hai trả **cùng** `entitlementId`, không cấp thêm quyền. Không sinh đơn hàng,
không sinh bút toán ví.

| Mã | Khi nào |
| --- | --- |
| `404 Error.InvitationNotFound` | không tồn tại, **hoặc không phải lời mời của bạn** |
| `409 Error.InvitationCancelled` | publisher đã huỷ |
| `409 Error.InvitationExpired` | đã quá `expiresAt` |
| `422 Error.InvitationReceiverNotCustomer` | tư cách khách hàng đã mất kể từ lúc được mời |

### 4.3 Thư viện bản dùng thử

```http
GET /launcher/beta-products
```

```jsonc
{
  "items": [{
    "productId": "uuid",
    "name": "Trợ lý đặt lịch",
    "shortDescription": null,
    "thumbnailUrl": "/api/v1/statics/images/<staticId>",   // có thể null
    "publisherDisplayName": "Studio ABC",
    "accessSource": "INVITATION",          // hoặc "OWNER"
    "entitlement": {                       // null khi accessSource = "OWNER"
      "id": "uuid", "startsAt": "...", "expiresAt": "..."
    },
    "currentBeta": {
      "id": "uuid",
      "version": "0.0.1-beta.3",
      "packageHash": "<64 hex>",
      "publishedAt": "...",
      "packageSize": 1048576,              // SỐ, không phải chuỗi
      "minimumLauncherVersion": "0.0.0",
      "minimumRuntimeVersion": "0.0.0"
    }
  }]
}
```

Không phân trang.

`accessSource` **quyết định cách hiển thị.** `OWNER` nghĩa là người đang đăng nhập là
publisher của sản phẩm — họ vào bằng quan hệ sở hữu, nên `entitlement` là `null` và không có
ngày hết hạn để hiện. Người vừa sở hữu vừa được mời chỉ thấy **một** mục, nhánh chủ sở hữu
thắng.

Ba điều khác với thư viện công khai:

- **Luôn là bản hiện hành.** Publisher dựng bản mới thì mục này tự đổi sang bản mới, không
cần mời lại, không cần cấp lại quyền. Bản cũ biến mất.
- **Sản phẩm ở trạng thái nháp vẫn hiện.** Sản phẩm chỉ có bản dùng thử không bao giờ rời
`DRAFT`, nên lọc theo trạng thái sẽ làm nó biến mất.
- **Danh sách rỗng, không phải** `403`, khi người gọi không thoả nhánh nào.

`minimumLauncherVersion` / `minimumRuntimeVersion` hiện trả `0.0.0` cho mọi bản dùng thử.
Nghĩa là **chưa có chốt chặn tương thích**: Launcher đời cũ sẽ hỏng lúc chạy thay vì được báo
cập nhật. Đây là giới hạn đã biết, không phải giá trị thật.

### 4.4 Tải gói

```http
GET /products/:productId/beta/package-download
```

**Không** nhận `releaseId`: route luôn trả bản dùng thử **hiện hành**.

```jsonc
{
  "package": {
    "productId": "uuid",
    "releaseId": "uuid",
    "version": "0.0.1-beta.3",
    "packageHash": "<64 hex>"
  },
  "fileName": "<productId>-0.0.1-beta.3.a2m",
  "packageSizeBytes": "7865",        // CHUỖI ở đây, khác với packageSize trong 4.3
  "downloadUrl": "https://...",      // URL đã ký, dùng ngay
  "expiresAt": "2026-12-16T10:15:00.000Z"
}
```

| Mã | Khi nào |
| --- | --- |
| `404 Error.BetaPackageUnavailable` | sản phẩm không tồn tại, chưa có bản dùng thử, hoặc gói đã bị thu hồi |
| `403 Error.PrivateBetaAccessDenied` | không giữ quyền `PRIVATE` còn hiệu lực và không phải chủ sở hữu; hoặc tài khoản bị khoá |

**Đây là route duy nhất tải được gói beta.** `GET /products/:productId/package-download` chỉ
kiểm quyền `PUBLIC` nên luôn từ chối người được mời.

Chủ sở hữu tải được **không cần bất kỳ lời mời hay quyền nào** — Launcher không phải xử lí gì
thêm, cùng một lời gọi cho cả hai nhánh.

---

## 5. Thư gửi publisher

Backend tự gửi, Studio không gọi gì:

| Khi nào | Nội dung |
| --- | --- |
| Workflow sai | danh sách lỗi, cắt ở 10 mục |
| Đóng gói hỏng | thông báo chung, không chi tiết kỹ thuật |
| Phát hành thành công | số hiệu phiên bản |

**Lỗi hạ tầng khi quét không sinh thư.** Trạng thái đọc được qua `GET /projects/:id/beta`
(`lastFailure.scanStatus = "ERROR"`), và publisher bấm Build lại được bình thường — một lượt
quét chết vì hạ tầng **không** khoá chức năng dựng.

---

## 6. Quyền truy cập

Mười route trên đều qua chốt phân quyền theo đường dẫn. Mỗi route cần một dòng `Permission`
scope `OWN` gán cho vai tương ứng:

| Route | Vai |
| --- | --- |
| `POST /projects/:projectId/beta/build` | PUBLISHER |
| `GET /projects/:projectId/beta` | PUBLISHER |
| `POST /products/:productId/invitations` | PUBLISHER |
| `DELETE /invitations/:invitationId` | PUBLISHER |
| `GET /products/:productId/private-entitlements` | PUBLISHER |
| `DELETE /products/:productId/private-entitlements/:entitlementId` | PUBLISHER |
| `GET /invitations/me` | CUSTOMER |
| `POST /invitations/:invitationId/accept` | CUSTOMER |
| `GET /launcher/beta-products` | PUBLISHER + CUSTOMER |
| `GET /products/:productId/beta/package-download` | PUBLISHER + CUSTOMER |

**Thiếu dòng nào thì route đó trả** `403 Forbidden` **trơn, không có mã lỗi nào chỉ ra nguyên
nhân.** Nếu client gặp `403` mà không phải `Error.PrivateBetaAccessDenied`, hỏi backend xem
permission đã seed chưa — đừng tự suy luận là lỗi logic.

SQL seed: `specs/017-private-beta-share/contracts/own-permissions.sql`.

---

## 7. Kế hoạch triển khai trong Studio

Phạm vi: **chỉ Studio** (mục 2 và 3). Mục 4 là việc của Launcher; mục 5 backend tự lo. Studio gọi cloud
qua Electron Main (`src/infrastructure/electron/host-*-client.ts` ↔ `studio-host-api.ts`), nên mỗi phase
đi theo chiều dọc: `domain → application → infrastructure/electron → presentation`.

Quy ước chung cho mọi phase:

- Mọi thân yêu cầu `.strict()` → schema client cũng `.strict()`, không gửi thừa khoá (đặc biệt không
gửi `projectId` trong thân `build`).
- Response parse bằng schema chặt, `packageSize`/`packageSizeBytes` không dùng ở Studio nên bỏ qua.
- Map lỗi theo `message` dạng `Error.*` sang thông báo tiếng Việt; `403` trơn → "thiếu quyền, liên hệ
backend", không suy diễn.
- Mỗi phase kết thúc bằng `npm run quality` + Vitest pass và có thể merge độc lập.

### Phase 0 — Chốt tiền đề ✅

- [x] Xác nhận backend đã seed `Permission` scope `OWN` cho 6 route PUBLISHER (mục 6;
  ```
  `specs/017-private-beta-share/contracts/own-permissions.sql`), nếu không mọi route sẽ `403` trơn.
  ```
- [x] Xác định cách Studio biết `productId` của một project (build chỉ cần `projectId`, mời/quyền cần
  ```
  `productId`). Kiểm tra `host-project-cloud-client.ts` / domain `project` đã giữ `productId` chưa;
  nếu chưa, thêm vào model cloud-link.
  ```
- [x] Xác định `sourceDraftVersion` lấy từ đâu (revision bản nháp cloud đã có trong
  ```
  `cloud-project-draft-integration.md`).
  ```

- Kết quả: danh sách việc cần bổ sung ở domain; không đổi hành vi người dùng.

**Kết quả Phase 0 (đã khảo sát code):**

- ⚠️ `productId` **chưa có trong Studio.** `CloudProject` (`project-cloud.types.ts`) và schema
`projects` chỉ có `id`, `publisherAccountId`…; không route nào trong tài liệu này trả `productId` từ
`projectId`. Use case mời/quyền nhận `productId` làm tham số. **Cần backend/Studio chốt nguồn**
(vd. trả `productId` trong `GET /projects/:id`, hoặc route tra cứu) trước Phase 4–5.
- `sourceDraftVersion` = `draftState.remoteVersion` của snapshot local sau khi `sync` thành công; use
case `startBuild` nhận nó tường minh, UI (Phase 4) chịu trách nhiệm sync trước.
- Permission seed vẫn là việc của backend, chưa xác nhận được từ Studio: nếu gặp `PRIVATE_FORBIDDEN` hãy
hỏi backend.

### Phase 1 — Domain & contract (client types) ✅

- [x] `domain/project/private-beta.ts`: kiểu `BetaBuildRequest`, `BetaStatus` (`currentBeta`,
  ```
  `activeBuild`, `buildFailure`, `lastFailure` + `findings`), `Invitation`, `PrivateEntitlement`,
  `Paged<T>`.
  ```
- [x] Zod schema request/response (mục 2.1, 2.2, 3.1, 3.3, 3.4), `.strict()` cho request; `findings`
  ```
  giữ nguyên văn.
  ```
- [x] Bảng mã lỗi `Error.*` → kiểu lỗi domain (`PrivateBuildAlreadyRunning`,
  ```
  `WorkflowRevisionDraftVersionConflict` kèm `currentVersion`, `InvitationReceiver*`,
  `InvitationPeriodInvalid`, `InvitationRateLimitExceeded`, `PrivateEntitlement*`, …).
  ```
- [x] Unit test: parse mẫu JSON trong tài liệu này, từ chối khoá thừa, thiếu `reason`.

Vị trí thực tế: kiểu ở `src/domain/private-sharing/private-sharing.ts` (kèm `derivePrivateBuildState`); schema
request `.strict()` ở `src/application/private-sharing/private-sharing-input.ts`; schema response ở
`electron/main/api/private-sharing.api.ts` (theo quy ước `project-cloud.api.ts`, `findings` để `.loose()`
vì trả nguyên văn). Lỗi riêng `PrivateSharingError` (mã `PRIVATE_*`), không nhét vào `CloudProjectErrorCode`.

### Phase 2 — Transport: Electron Main + IPC ✅

- [x] `infrastructure/electron/host-private-sharing-client.ts` (Main) với 6 hàm:
  ```
  `startBuild`, `getPrivateStatus`, `createInvitation`, `cancelInvitation`, `listEntitlements`,
  `revokeEntitlement`. Dùng chung Bearer token + refresh/retry của `host-auth-client`.
  ```
- [x] Xử lý đặc biệt: `202` (build), `200` (mời trùng trả lại lời mời cũ), `204` không thân
  ```
  (huỷ/thu hồi), `DELETE` entitlement **có thân** `{ reason }`.
  ```
- [x] Khai báo kênh IPC trong `studio-host-api.ts` + preload; renderer chỉ thấy kiểu đã parse.
- [x] Test client với mock HTTP: envelope, lỗi 404/409/422 (message mảng), 403 trơn.

Đã thêm: `electron/main/api/private-sharing.api.ts`, `ipc/register-private-sharing-handlers.ts`,
`private-sharing/create-private-sharing-service.ts`, 6 kênh `studio:private-sharing:*`, preload,
`StudioHostApi.privateSharing`, `host-private-sharing-client.ts` (Renderer). `HostError` có thêm `details`
để chuyển `currentVersion`. Lưu ý: `403` trơn → `PRIVATE_FORBIDDEN`; mọi `404` chung chung → `PRIVATE_PROJECT_NOT_FOUND`
nếu `message` không nhận ra (backend cố ý không phân biệt).

### Phase 3 — Application layer (use case) ✅

- [x] `application/private-sharing/`: `startPrivateBuild`, `refreshPrivateStatus`, `sendInvitation`,
  ```
  `cancelInvitation`, `listPrivateEntitlements`, `revokePrivateEntitlement`.
  ```
- [x] `startPrivateBuild`: đảm bảo bản nháp đã sync cloud và lấy đúng `sourceDraftVersion`; khi gặp
  ```
  `WorkflowRevisionDraftVersionConflict` thì trả `currentVersion` để UI đề nghị đồng bộ lại.
  ```
- [x] Polling tiến độ: store riêng, chu kỳ 3–5s khi `activeBuild != null`, dừng khi null hoặc rời màn
  ```
  hình; không quay vòng sau lượt dựng xong (mục 2.2).
  ```
- [x] Validate đầu vào mời: email, `startsAt < expiresAt`, không ở quá khứ, offset ISO 8601.
- [x] Test: state machine trạng thái Build (4 hàng trong bảng mục 2.2), polling dừng đúng lúc.

Đã thêm: `PrivateSharingService` (validate trước khi chạm mạng, refresh token 1 lần), `build-status-poller.ts`
(mặc định 4s, dừng khi `activeBuild == null`, retry lỗi retryable tối đa 5 lần liên tiếp).
Test: `tests/unit/private-sharing.test.ts` (22 test). `npm run quality` + `vitest run` (99 test) pass.
Chưa có: UI (Phase 4–5) và test tích hợp với backend thật (Phase 6).

### Phase 4 — UI dựng bản dùng thử (mục 2) ✅

- [x] Nút **Start build** trên toolbar/menu project cloud; vô hiệu khi `activeBuild != null` hoặc chưa
  ```
  sync/đăng nhập; ô nhập `changelog` (≤ 2000 ký tự, mặc định "Private build" do server điền).
  ```
- [x] Panel **Private status**: bản hiện hành (`version`, `publishedAt`, `packageHash` rút gọn), tiến độ
  ```
  (`PENDING_SCAN → READY_FOR_REVIEW → APPROVED`, `scanStatus`).
  ```
- [x] Hiển thị **khác nhau** theo mục 2.2:
  ```
  `lastFailure` → liệt kê `findings`, bấm vào nhảy tới node (`nodeId`) và đối chiếu Diagnostics;
  `buildFailure` → "đóng gói hỏng, thử lại"; cả hai đều bật lại nút Build.
  ```
- [x] Toast cho `409 PrivateBuildAlreadyRunning`; hộp thoại đồng bộ lại cho conflict draft version.
- [x] Component test các trạng thái; kiểm bằng mắt trên `dev:desktop`.

Đã thêm: nút **Build** trên toolbar `MainWorkflowPage` (chỉ hiện với project cloud) mở
`features/private-sharing/PrivateBuildDialog.tsx`; store `stores/private-build-store.ts` (Zustand vanilla, tạo
theo dialog, dừng poll khi đóng); helper `private-build-presentation.ts`.

- Nút Build chỉ bật khi project đã có `remoteProjectId`, **không dirty**, `syncStatus === 'synced'` và có
`baseRemoteVersion`; `sourceDraftVersion` = `baseRemoteVersion`. Lý do bị chặn hiển thị dưới ô changelog.
- Sau `202`, server có thể chưa hiện `activeBuild` ngay → store giữ trạng thái "Building" tối đa 5 lần hỏi
lại cho tới khi thấy kết quả của đúng submission đó (hoặc `currentRelease` đổi). `poller` có thêm
`shouldContinue`.
- `409 PrivateBuildAlreadyRunning` → chuyển sang theo dõi lượt dựng đang chạy; lệch phiên bản bản nháp →
thông báo kèm `currentVersion`, người dùng tự Sync lại (chưa có nút Sync ngay trong dialog).
- Test: `tests/component/private-build-dialog.test.tsx` (10 test). Chưa kiểm bằng mắt trên `dev:desktop`
(cần đăng nhập + backend có endpoint riêng tư).

### Phase 5 — UI mời & quản lý quyền (mục 3) ✅

- [x] Tab/Dialog **Private sharing** cho sản phẩm: form mời (email + chọn ngày bắt đầu/kết thúc, gửi
  ```
  kèm offset múi giờ), thông báo "mời trùng → trả lại lời mời đang treo" (HTTP 200, không phải lỗi).
  ```
- [x] Map 4 mã `422` thành lời hướng dẫn sửa cụ thể; `409 RateLimit` hiển thị "tối đa 20 lời mời/giờ".
  ```
  Không tiết lộ thêm suy đoán về tài khoản vượt quá những gì backend trả.
  ```
- [x] Danh sách quyền (phân trang `page/limit`): `username`, `status`, `startsAt`, `expiresAt` (có thể
  ```
  `null` = không hết hạn); chỉ quyền dùng thử, không lẫn quyền đã mua.
  ```
- [x] Thu hồi: xác nhận + ô **lý do bắt buộc** (1–500 ký tự); ghi chú UI "không ngắt phiên đang chạy,
  ```
  chặn phiên mới và tải gói".
  ```
- [x] Huỷ lời mời chưa chấp nhận (idempotent); `409 InvitationAlreadyAccepted` → chuyển hướng sang
  ```
  thu hồi quyền.
  ```
- [x] Lưu ý: API **không có route liệt kê lời mời đang chờ phía publisher** — chỉ giữ lời mời vừa gửi
  ```
  trong phiên UI để huỷ; nếu cần liệt kê lâu dài thì ghi thành yêu cầu backend.
  ```

**Giải quyết khoảng trống** `productId` **(Phase 0):** backend `Product.projectId` là `@unique` (1–1) và
`GET /products` (publisher) trả mỗi item kèm `project.id`. Studio tra `productId` bằng cách duyệt
`GET /products?page&limit=100` (tối đa 20 trang) và khớp `project.id` — `PrivateSharingService.resolveProductId`,
kênh IPC `studio:private-sharing:resolve-product`. Không cần backend đổi gì. Chưa có product → dialog báo
"build a private version first".

Đã thêm: nút **Share** trên toolbar mở `PrivateSharingDialog.tsx`; store
`stores/private-sharing-store.ts`. Hành vi đáng chú ý:

- Hai ô `datetime-local` (giờ máy) đổi sang ISO 8601 UTC (`Z`, hợp lệ là có offset) khi gửi; kiểm tra
`end > start` và `end` chưa qua ở client trước khi gọi mạng.
- Mời trùng (HTTP 200 trả lời mời cũ) → toast "đã có lời mời đang chờ", không thêm dòng thứ hai.
- Huỷ lời mời đã được chấp nhận (`409`) → bỏ khỏi danh sách tạm, tải lại danh sách quyền, báo "thu hồi
quyền thay vì huỷ".
- Thu hồi: form lý do bắt buộc ngay tại hàng (1–500 ký tự), ghi chú "không ngắt phiên đang chạy".
- Danh sách quyền phân trang 10/trang; `expiresAt = null` hiện "No expiry".
- Giới hạn API: không có route liệt kê lời mời đang chờ của publisher, nên danh sách "Pending invitations"
chỉ chứa lời mời gửi trong phiên hiện tại (có ghi chú trên UI).
- Test: `tests/component/private-sharing-dialog.test.tsx` (12 test) + test `resolveProductId`. Chưa kiểm bằng
mắt trên `dev:desktop`.

### Phase 6 — Hoàn thiện & kiểm thử end-to-end ✅ (phần tự động) / ⏳ (backend thật)

- [x] `403` trơn → `PRIVATE_FORBIDDEN`; mất mạng → `PRIVATE_NETWORK_UNAVAILABLE` (retryable); `401` → refresh token
  ```
  1 lần rồi thử lại; mọi dialog có trạng thái loading/rỗng/lỗi (Phase 4–5).
  ```
- [x] Test tích hợp `tests/integration/private-sharing.integration.test.ts`: stack thật (store → service →
  ```
  gateway axios → HTTP thật) trỏ vào server giả `private-sharing-mock-server.ts` dựng đúng hợp đồng tài liệu
  này. Kịch bản: build → theo dõi → mời → (giả lập Accept) → xem quyền → thu hồi → mời lại (cùng
  `entitlementId`); mời trùng; huỷ khi đã chấp nhận; thu hồi lần hai.
  ```
- [x] Kịch bản lỗi: workflow sai (`findings` nguyên văn, giữ khoá lạ), đóng gói hỏng, build hỏng không thay bản
  ```
  cũ, lệch `sourceDraftVersion` (`currentVersion`), build đang chạy (`409`), response thừa khoá bị từ
  chối (strict), thân build không chứa `projectId`, `DELETE` thu hồi có thân `{ reason }`, lời mời không
  lộ email.
  ```
- [x] `private-sharing-ipc.test.ts`: một handler mỗi kênh, từ chối sender không tin cậy, lỗi lạ không lộ chi tiết.
- [x] `private-sharing-live.test.ts`: smoke test **chỉ đọc** với backend thật, tự bỏ qua nếu thiếu env:

```bash
A2MATEX_PRIVATE_API_URL=http://localhost:9999 \
A2MATEX_PRIVATE_TOKEN=<access token PUBLISHER> \
A2MATEX_PRIVATE_PROJECT=<cloud projectId> \
npx vitest run tests/integration/private-sharing-live.test.ts
```

- [ ] **Chưa làm được:** chạy với backend thật. Kiểm tra lúc làm: `a2matex-be` (nhánh `staging`) **chưa có**
  ```
  route dựng (`.../beta/build`), `invitations`, `private-entitlements` (chỉ có `specs/` đến 013) và không đang chạy
  ở `localhost:9999`. Server giả là suy diễn từ tài liệu này, nên khi backend có route, hãy chạy smoke
  test trên và xem có lệch schema/mã lỗi nào không (đặc biệt: `GET /projects/:id/beta` trả `404` khi
  chưa dựng, thân `422`, và `GET /products` có trả product `DRAFT` không).
  ```
- [ ] Chưa kiểm bằng mắt trên `npm run dev:desktop` (cần đăng nhập + backend).
- [ ] README mục cloud chưa cập nhật (không có mục riêng tư để sửa; nên thêm khi có backend thật).

### Thứ tự & phụ thuộc

```text
Phase 0 → Phase 1 → Phase 2 → Phase 3 ─┬─ Phase 4 (build)
                                        └─ Phase 5 (mời/quyền)   ← 4 và 5 làm song song được
                                                   └→ Phase 6
```

Phase 4 và 5 độc lập về file (màn hình khác nhau) nên có thể giao hai người; Phase 5 không cần bản
build thành công để phát triển (dùng mock), nhưng test thật cần một bản dùng thử đã phát hành.

### Ghi chú đặt tên & giao diện (cập nhật sau Phase 6)

- Phía Studio **không dùng từ "beta"**: UI, tên file/thư mục, kênh IPC (`studio:private-sharing:`*),
mã lỗi (`PRIVATE_*`) và kiểu domain (`PrivateStatus`, `currentRelease`…) đều gọi là *private*.
- Chỉ còn đúng các chỗ **buộc phải khớp backend** (tên trên dây): đường dẫn `/projects/:id/beta` và
`/beta/build`, khoá phản hồi `currentBeta` (đổi sang `currentRelease` ngay trong schema gateway) và chuỗi lỗi
`Error.InvitationNoBetaRelease`. Mục 0–6 phía trên là hợp đồng nguyên văn của backend nên giữ nguyên.
- Thanh công cụ workspace thu gọn theo **độ rộng của chính thanh** (container query): dưới 1280px các nút chỉ
còn biểu tượng (có `aria-label` + tooltip), dưới 1100px ẩn huy hiệu Runtime/cloud, dưới 760px ẩn huy hiệu
Saved; breadcrumb tự cắt gọn thay vì đè lên nút. Chưa kiểm bằng mắt trên app thật.
