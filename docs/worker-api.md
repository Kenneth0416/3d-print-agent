# agent 後端 ↔ forma-worker 接口

完整契約在 [`forma-worker/README.md`](../forma-worker/README.md)，那份是唯一權威版本，這裡不重複。

摘要（默認地址 `http://localhost:8090`，後端用 `FORMA_WORKER_URL` 配置）：

| 接口 | 用途 |
|---|---|
| `GET /health` | 健康檢查 |
| `GET /v1/spec` | Forma-Pipe 語法說明（放進 system prompt） |
| `GET /v1/printers` | 18 個打印機配置與材料 |
| `POST /v1/params` | 抽取腳本參數（不求值） |
| `POST /v1/eval` | 完整重跑腳本：零件、包圍盒、參數、lint、實測驗收 `checks`，可選 GLB 與渲染圖 |
| `POST /v1/query` | summary / part / features / lint / section / clearance |
| `POST /v1/render` | PNG 視圖，可疊加 DFM 熱力圖 |
| `POST /v1/print/check` | forma-print DFM 檢查，可自動擺放、返回熱力圖 |
| `POST /v1/export` | 導出 STL / 3MF / STEP / GLB / OBJ |

每個請求都帶完整 `script` 和 `overrides`，worker 無狀態；所有長度單位為 mm。
