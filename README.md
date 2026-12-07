# forma 3D 打印建模工作台

用自然語言建模、可打印性檢查與社區分享的 Web 應用，基於 [forma](https://github.com/wrong-nebula/forma) 引擎與 pi coding agent。

| 目錄 | 內容 |
|---|---|
| `frontend/` | Web 建模工作台（對話、3D 預覽、參數、需求卡、打印檢查） |
| `backend/` | pi agent 後端與 forma 擴展（`/api/agent/*`） |
| `forma-worker/` | 無狀態沙箱求值服務（eval / render / print check / export） |
| `platform/` | 賬號、作品管理與社區分享 |
| `docs/` | 各服務之間的接口契約 |
