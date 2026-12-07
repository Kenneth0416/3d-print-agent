# Platform API — 賬號、作品、社區

服務：`platform/`（Node 22 + Fastify + PostgreSQL 16 + S3 兼容對象存儲），默認端口 **8788**。
所有路徑同源掛在網關下：`/api/auth`、`/api/me`、`/api/users`、`/api/works`、`/api/files`、`/api/community`、`/api/admin`、`/.well-known/jwks.json`。
（agent 後端在 `/api/agent/*`，端口 8787，見 `api.md`。）

## 通用約定

- 請求/響應均為 JSON（文件上傳除外，用 `multipart/form-data`）。
- 錯誤統一為 `{ "error": { "code": "snake_case", "message": "…", "details"?: … } }`。
  常見 code：`validation_error`(400，`details` 為 `[{path, message}]`)、`unauthorized`(401)、`invalid_credentials`(401)、`forbidden`(403)、`account_suspended`(403)、`not_found`(404)、`email_taken` / `handle_taken` / `already_reported`(409)、`rate_limited`(429)。
- 分頁：列表返回 `{ items: [...], nextCursor: string | null }`，下一頁帶 `?cursor=<nextCursor>`；`limit` 默認 24。
- 時間為 ISO 8601 字符串；ID 為 UUID。
- 不屬於你的私有資源一律 404（不洩露是否存在）。

## 鑑權

| 項 | 說明 |
|---|---|
| Access token | JWT **ES256**，15 分鐘，`Authorization: Bearer <token>` |
| Claims | `sub`(userId)、`handle`、`role`(`user`/`moderator`/`admin`)、`sid`(會話 id)、`iss`=`forma-platform`、`aud`=`forma` |
| 公鑰 | `GET /.well-known/jwks.json`（其他服務用 `jose.createRemoteJWKSet` 驗證） |
| Refresh token | httpOnly cookie `forma_rt`（path `/api/auth`，30 天，每次刷新原子輪換；多個標籤頁同時刷新時，30 秒內用剛輪換掉的 token 仍返回 access token（不發新 cookie），超出後重用舊 token 會吊銷整個會話）。非瀏覽器客戶端也可在 body 傳 `refreshToken`。 |

前端流程：登錄/註冊拿到 `accessToken` 存內存；收到 401 或快過期時 `POST /api/auth/refresh`（`credentials: 'include'`）換新；頁面刷新後先調一次 refresh 恢復登錄態。登出、遠程登出、重置密碼、封禁後，對應會話的 access token 在 platform 上立即失效（每個請求校驗會話與用戶狀態）。修改郵箱會作廢所有未使用的驗證/重置鏈接。

### 登錄響應 `LoginResponse`
```json
{ "accessToken": "eyJ…", "tokenType": "Bearer", "expiresIn": 900, "refreshToken": "<sid>.<secret>",
  "user": Me }
```
`Me` = `{ id, handle, displayName, bio, avatarUrl, email, emailVerified, role, hasPassword, createdAt }`
`UserPublic` = `{ id, handle, displayName, bio, avatarUrl }`

### /api/auth
| 方法 | 路徑 | Body | 返回 |
|---|---|---|---|
| POST | `/register` | `{email, password(≥8), handle(3–30, a-z0-9_-), displayName?}` | 201 `LoginResponse`；發驗證郵件 |
| POST | `/login` | `{email, password}`（`email` 也可填 handle） | `LoginResponse` |
| POST | `/refresh` | `{refreshToken?}` 或 cookie | `LoginResponse` |
| POST | `/logout` | `{refreshToken?}` 或 cookie | 204 |
| POST | `/verify-email` | `{token}`（郵件鏈接 `PUBLIC_URL/verify-email?token=…`） | `{ok}` |
| POST | `/verify-email/resend` | 需登錄 | 204 |
| POST | `/password/forgot` | `{email}` | 204（無論郵箱是否存在） |
| POST | `/password/reset` | `{token, password}`（鏈接 `PUBLIC_URL/reset-password?token=…`，1 小時） | `{ok}`；登出所有設備 |
| GET | `/oauth/providers` | — | `{providers: ["github","google"]}`（只列已配置的） |
| GET | `/oauth/:provider/start?redirect=/path` | — | 302 到 GitHub/Google |
| GET | `/oauth/:provider/callback` | — | 設置 `forma_rt` 後 302 到 `PUBLIC_URL + redirect`；失敗 302 到 `PUBLIC_URL/login?oauth_error=<code>`。前端隨後調 `/refresh` 拿 token。 |

OAuth 用驗證過的同郵箱會自動綁定已有賬號；新用戶自動生成 handle。

### /api/me（需登錄）
| 方法 | 路徑 | Body | 返回 |
|---|---|---|---|
| GET | `/` | — | `Me` |
| PATCH | `/` | `{displayName?, bio?, handle?}` | `Me` |
| POST | `/email` | `{email, password}` | `Me`（重新發驗證郵件） |
| POST | `/password` | `{currentPassword?, newPassword}`（OAuth 賬號首次設置可省略 current） | `{ok}`；登出其他設備 |
| PUT | `/avatar` | multipart `file`（png/jpeg/webp） | `Me` |
| DELETE | `/avatar` | — | `Me` |
| GET | `/sessions` | — | `{items: [{id, userAgent, ip, createdAt, lastUsedAt, current}]}` |
| DELETE | `/sessions/:id` | — | 204（遠程登出） |
| GET | `/favorites` | — | 收藏的作品（`GalleryItem` 分頁） |
| GET | `/likes` | — | 點讚的作品（`GalleryItem` 分頁） |
| DELETE | `/` | `{confirmHandle, password?}` | 204；永久刪除賬號及其全部作品 |

### /api/users（公開）
| GET | `/:handle` | `UserPublic + {joinedAt, stats: {publishedWorks, likesReceived}}` |
|---|---|---|
| GET | `/:handle/works` | 該用戶公開作品（`GalleryItem` 分頁） |

## 作品 /api/works（全部需登錄，只能操作自己的）

數據模型：一個 **Work** 有多個不可變的 **Version**（`script` + `params` 覆蓋值 + `spec` 需求卡/spec.json + 消息），每個 Version 可掛 **File**（縮略圖、STL/3MF/GLB 等導出件）。`currentVersionId` 是工作區最新版本；`publishedVersionId` 是社區展示的版本（可與 current 不同，草稿不會洩露）。

```ts
Work = {
  id, title, description, tags: string[], visibility: 'private'|'unlisted'|'public',
  license: string /* 默認 CC-BY-4.0 */, allowRemix: boolean,
  currentVersionId, publishedVersionId, publishedAt,
  remixedFrom: { workId, versionId } | null,
  stats: { likes, favorites, comments, remixes, views },
  thumbnailUrl: string | null, hidden: boolean, hiddenReason, deletedAt, createdAt, updatedAt
}
WorkDetail = Work & { canEdit: true, versionCount: number, currentVersion: Version | null }
VersionMeta = { id, number, parentVersionId, message, agentSessionId, thumbnailUrl, createdAt }
Version = VersionMeta & { script: string, params: object, spec: object, files: File[] }
File = { id, kind, filename, contentType, size, sha256, url: '/api/files/:id', createdAt }
```

| 方法 | 路徑 | Body / Query | 返回 |
|---|---|---|---|
| GET | `/` | `?q=&sort=updated\|created\|title&visibility=&trash=true&limit=&cursor=` | `{items: Work[], nextCursor}` |
| POST | `/` | `{title?, description?, tags?, license?, allowRemix?, script?, params?, spec?, message?, agentSessionId?}`（帶 `script` 時同時建 v1） | 201 `WorkDetail` |
| GET | `/:id` | — | `WorkDetail`。**非所有者 404** —— agent 後端用它做「能否編輯」檢查 |
| PATCH | `/:id` | `{title?, description?, tags?, license?, allowRemix?}` | `WorkDetail` |
| DELETE | `/:id` | `?permanent=true` 永久刪除，否則移入回收站（布爾查詢參數只接受 `true/false/1/0`） | 204 |
| POST | `/:id/restore` | — | `WorkDetail`（從回收站恢復） |
| POST | `/:id/duplicate` | `{title?}` | 201 `WorkDetail`（複製當前版本與文件） |
| GET | `/:id/versions` | — | `{items: VersionMeta[]}`（新→舊） |
| POST | `/:id/versions` | `{script, params?, spec?, message?, agentSessionId?, parentVersionId?}` | 201 `Version`，成為 current |
| GET | `/:id/versions/:vid` | — | `Version` |
| POST | `/:id/versions/:vid/restore` | — | 201 `Version`（複製舊版本為新版本，歷史不改寫） |
| POST | `/:id/versions/:vid/files` | multipart：`kind`(`thumbnail`\|`stl`\|`3mf`\|`step`\|`glb`\|`obj`\|`gcode`\|`other`) + `file`（`kind` 必填，且須在 `file` 字段**之前**追加到 FormData，否則 400 `bad_kind`） | 201 `File`；每版本只保留一張 thumbnail |
| DELETE | `/:id/files/:fid` | — | 204 |
| GET | `/:id/export` | `?versionId=` | 下載 `*.forma.json`：`{format:'forma-work@1', work, version:{script,params,spec,…}, files}` |
| POST | `/import` | 上面的 bundle JSON | 201 `WorkDetail` |
| POST | `/:id/publish` | `{visibility?: 'public'\|'unlisted', versionId?, title?, description?, tags?, license?, allowRemix?}` | `WorkDetail`；默認發布 current 版本 |
| POST | `/:id/unpublish` | — | `WorkDetail`（變回 private） |

`unlisted` = 有鏈接可看、可 remix，但不出現在畫廊與個人主頁。

### 與 agent 會話的銜接（已與 backend 線程約定）
1. 前端打開作品 → 以 `workId` 作為 agent project id 建立會話；backend 用 JWKS 驗 JWT，並轉發用戶 token 調 `GET /api/works/:id`，200 即可編輯。
2. agent 產生 Revision 後由**前端**保存：`POST /api/works/:id/versions {script, params, spec, message, agentSessionId}`，再把 backend 給的 `thumb.png` / `model.glb` 上傳到 `POST /api/works/:id/versions/:vid/files`。

## 文件 /api/files
`GET /api/files/:id` —— 所有者可讀全部文件；其他人只可讀頭像和「已發布版本」的文件（作品被隱藏/取消發布後立即不可讀）。本地存儲直接回傳文件（thumbnail/avatar 為 inline，其餘為 attachment）；S3 存儲 302 到 5 分鐘簽名 URL。`<img src>` 可直接用（自己的私有文件需要帶 token 時，前端用 fetch + blob URL）。

## 社區 /api/community

```ts
GalleryItem = Work 去掉 currentVersionId/hidden/hiddenReason/deletedAt
  & { author: UserPublic, viewer: { liked, favorited } | null /* 未登錄為 null */ }
```

| 方法 | 路徑 | Body / Query | 返回 |
|---|---|---|---|
| GET | `/works` | `?sort=popular\|new\|top&q=&tag=&limit=&cursor=` | `{items: GalleryItem[], nextCursor}`；`popular` = 讚/收藏/remix/評論按時間衰減 |
| GET | `/tags` | — | `{items: [{tag, count}]}`（熱門標籤，最多 40） |
| GET | `/works/:id` | — | `GalleryItem & { remixedFrom: {workId,title,authorHandle}\|null, publishedVersion: {id, number, script, params, spec, message, createdAt, files: File[]}, viewer: {liked, favorited, isOwner}\|null }`；瀏覽數 +1 |
| GET | `/works/:id/remixes` | 分頁 | 該作品被公開的 remix |
| PUT / DELETE | `/works/:id/like` | — | `{liked, count}`（冪等） |
| PUT / DELETE | `/works/:id/favorite` | — | `{favorited, count}`（冪等） |
| GET | `/works/:id/comments` | `?limit=&cursor=`（時間正序） | `{items: Comment[]}` |
| POST | `/works/:id/comments` | `{body(≤2000), parentId?}` | 201 `Comment`；回覆只有一層（回覆的回覆歸到頂層評論下） |
| PATCH | `/comments/:cid` | `{body}` | 僅作者 |
| DELETE | `/comments/:cid` | — | 204；作者、作品主人或版主可刪（軟刪除，保留佔位以維持回覆串） |
| POST | `/works/:id/remix` | `{title?}` | 201 `Work & {canEdit}`：把發布版本（含文件）複製成我的私有作品，`remixedFrom` 指回原作；作者關閉 `allowRemix` 時 403 |
| POST | `/reports` | `{targetType: 'work'\|'comment'\|'user', targetId, reason: 'spam'\|'inappropriate'\|'copyright'\|'dangerous'\|'harassment'\|'other', details?}` | 201 `{id}`；同一人對同一目標只能舉報一次（409） |

`Comment = { id, parentId, body, deleted, hidden, author: UserPublic|null, createdAt, editedAt, canEdit }`

同一作品/評論收到 **5** 個不同用戶的未處理舉報時自動隱藏，等待版主處理。

## 管理 /api/admin（`moderator` 或 `admin`）
| 方法 | 路徑 | Body | 說明 |
|---|---|---|---|
| GET | `/reports` | `?status=open\|actioned\|dismissed` | 舉報列表，帶 `target` 預覽與 `reporter` |
| POST | `/reports/:id/resolve` | `{status: 'actioned'\|'dismissed', action?: 'none'\|'hide'\|'unhide'\|'suspend_user', note?}` | 同時關閉同一目標的所有未處理舉報；駁回會恢復被自動隱藏的作品 |
| POST | `/works/:id/hide` · `/works/:id/unhide` | `{reason?}` | 隱藏/恢復作品（作者在「我的作品」看到 `hidden` + `hiddenReason`） |
| POST | `/comments/:id/hide` · `/comments/:id/unhide` | `{reason?}` | |
| POST | `/users/:id/suspend` · `/users/:id/unsuspend` | `{reason?}` | 封禁會吊銷其所有會話並從畫廊隱藏其作品；封禁/解封版主或管理員需 admin（通過舉報處理時同樣檢查） |
| PATCH | `/users/:id/role` | `{role}` | 僅 admin |
| GET | `/log` | `?limit=` | 審核日誌 |

`ADMIN_EMAILS` 環境變量中的郵箱在**驗證郵箱後**自動成為 admin（未驗證不提權）。

## 其他
- `GET /healthz` → `{ok: true}`
- 限流：註冊/登錄 10 次/分鐘/IP，忘記密碼 5 次，評論 20 次，舉報 10 次。
