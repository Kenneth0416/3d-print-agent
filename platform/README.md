# forma platform — 賬號、作品、社區

`platform/` 是工作台的用戶與內容服務：賬號體系、作品（版本/文件）管理、社區分享與審核。API 見 [`../docs/platform-api.md`](../docs/platform-api.md)。

- **技術棧**：Node 22 · TypeScript · Fastify 5 · PostgreSQL 16（Kysely + 純 SQL 遷移）· S3 兼容對象存儲（MinIO / R2 / AWS，開發可用本地磁盤）
- **鑑權**：ES256 JWT access token（15 分鐘，JWKS 公開給其他服務驗證）+ httpOnly 輪換 refresh token；argon2id 密碼；可選 GitHub / Google 登錄
- **端口**：8788（agent 後端用 8787）

## 本地運行

```bash
cd platform
npm install
cp .env.example .env            # 按需修改；開發模式下不配 JWT key 會自動生成臨時 key
docker compose up -d postgres minio minio-init   # 或使用自己的 Postgres
npm run dev                     # 啟動時自動執行遷移（MIGRATE_ON_START=0 可關閉）
```

整套用 Docker：`docker compose up --build`（Postgres + MinIO + platform）。

生產環境必須設置：`NODE_ENV=production`、`JWT_PRIVATE_JWK`（`npm run keygen` 生成）、`COOKIE_SECURE=true`、`MAIL_DRIVER=smtp` + `SMTP_URL`、`STORAGE_DRIVER=s3` 及 S3 配置。

## 測試

測試跑在真實 PostgreSQL 上（每個測試文件建一個臨時數據庫）：

```bash
eval "$(scripts/test-pg.sh)"   # 在 /tmp 起一個臨時 PG 集群（無需 Docker），或自行 export TEST_DATABASE_URL=postgres://…/postgres
npm test
npm run typecheck
```

## 目錄

```
migrations/        純 SQL 遷移（按文件名順序，記錄在 schema_migrations）
src/app.ts         Fastify 組裝、鑑權鉤子、錯誤格式
src/routes/        auth · oauth · me · users · works · files · community · admin
src/lib/           tokens(JWT/JWKS) · sessions · password · emailTokens · works · serialize
src/storage/       local / s3 存儲驅動
test/              集成測試（vitest + fastify.inject）
```

## 設計要點

- 版本不可變；「恢復舊版本」= 複製成新版本，歷史不改寫。
- 社區只展示 `publishedVersionId` 指向的版本，繼續編輯的草稿不會洩露；文件下載權限也按此判斷。
- Remix / 複製共享同一個存儲對象（文件行引用計數，最後一個引用刪除時才刪對象）。
- 刪除作品默認進回收站；`?permanent=true` 才真正刪除。
- 計數（讚/收藏/評論/remix）反範式存在 `works` 上，在事務中維護。
- 5 個不同用戶舉報會自動隱藏，等待版主處理；封禁用戶即時失效（每個請求校驗用戶狀態）。
