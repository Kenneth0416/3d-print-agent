# backend — forma agent 後端

每個作品（platform 的 work）對應一個 [pi coding agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) 會話，加載自建的 forma 擴展。後端是模型狀態的唯一權威：版本、需求卡、分支和候選方案都在這裡；幾何計算全部交給無狀態的 `forma-worker`。

前端接口見 [`docs/api.md`](../docs/api.md)，worker 契約見 [`forma-worker/README.md`](../forma-worker/README.md)。

## 運行

```bash
cd backend
npm install
cp .env.example .env          # 填 ANTHROPIC_API_KEY
# 先啟動 forma-worker（:8090）與 platform（:8788），或：
FORMA_WORKER_URL=mock FORMA_AUTH=off npm run dev   # 不依賴其他服務的開發模式
```

| 環境變量 | 默認 | 說明 |
|---|---|---|
| `PORT` | `8787` | 監聽端口，路由都在 `/api/agent/*` |
| `DATA_DIR` | `./data` | 項目數據、版本文件、pi 會話 JSONL |
| `FORMA_WORKER_URL` | `http://localhost:8090` | `mock` 使用內置的假 worker（只認 `box()`） |
| `PLATFORM_URL` | `http://localhost:8788` | 用來取 JWKS 和校驗作品權限 |
| `FORMA_AUTH` | `on` | `off` 時所有請求都視為用戶 `dev` |
| `JWT_ISSUER` / `JWT_AUDIENCE` | `forma-platform` / `forma` | platform 簽發的 ES256 access token |
| `FORMA_MODEL` | `anthropic/claude-sonnet-5-5` | pi 模型目錄裡的 `provider/id` |
| `FORMA_THINKING` | `medium` | pi 思考等級 |
| `ANTHROPIC_API_KEY` | | 也支持 `OPENAI_API_KEY`、`GEMINI_API_KEY` |
| `CORS_ORIGINS` | 空 | 逗號分隔；同源代理時不需要 |

```bash
npm test                                            # mock worker + faux LLM，全離線
FORMA_WORKER_URL=http://localhost:8090 npm test     # 另跑一組打真 worker 的集成測試
npm run build && npm start
docker build -t forma-backend backend/
```

## 設計

```
frontend ──REST/SSE──▶ server.ts ──▶ ProjectAgent (每個作品一個 pi AgentSession)
                          │              └─ forma 擴展：7 個工具 + 鉤子
                          │                         │
                          └──── Modeler ◀───────────┘──HTTP──▶ forma-worker（沙箱求值）
                                  │
                              ProjectStore（project.json、revisions/、session/*.jsonl）
```

- **版本 = `{script, overrides}`**。每次修改都在全新 Scene 上完整重跑。agent 的提交記在工具結果的 `details`；用戶拖滑桿、回退記成 `forma-rev` 自定義條目（不進模型上下文）。切換分支時從 `getBranch()` 重建當前版本。
- **工具**（`src/agent/extension.ts`）：`model_apply`（edits / script / revert_to）、`params_set`、`model_query`、`model_view`、`print_check`、`model_try`（批量試算，不提交）、`spec_propose`（等用戶在界面上接受或拒絕）。導出不是工具，是 `GET /export`。內置的 bash/read/write/edit 不加載，`tool_call` 鉤子也會擋掉任何其他工具。
- **需求卡**：`before_agent_start` 把 Forma-Pipe 語法和需求卡放進 system prompt 的兩個 section（很少變，對提示緩存友好）。模型在 agent 之外被改過（滑桿、回退、切分支、壓縮）時，再補一條「狀態卡」消息。
- **壓縮**：`session_before_compact` 自己生成摘要，並把需求卡和模型狀態原樣附在摘要後面；失敗時退回 pi 默認壓縮（需求卡每輪都在 system prompt 裡，不會丟）。
- **鎖定**：`tool_call` 鉤子先求值改動，按**實測包圍盒**檢查鎖定尺寸（worker 的 `size` 檢查），不符就直接 block，什麼都不提交。改參數名或改成表達式都繞不過。滑桿提交走同一個檢查。
- **驗收**：`tool_result` 鉤子把驗收結果附在每次提交的結果後面；一輪結束時若仍有未通過項，`agent_before_settle` 補一條提示再跑一輪（每輪最多一次）。
- **候選方案**：`POST /candidates` 在當前位置加一個錨點條目，然後每個方案 `navigateTree` 回錨點、各跑一輪，形成帶標籤的 `/tree` 分支（不是 `/fork`）。需求卡在會話外，所有分支共享。
- **打印反饋**：孔太緊/太鬆會調整該打印機的孔徑補償，寫進需求卡 section 給模型。

## 未做 / 已知限制

- 項目數據存在本地文件系統，單進程；多實例部署需要換成共享存儲並把會話粘到同一實例。
- forma-print 的部分問題沒有 `location_mm`，前端只能靠熱力圖定位。
- `model_try` 是 direct 工具；pi 的 codemode 沒有加載。
