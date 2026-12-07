# forma 前端（建模工作台 + 賬號 / 作品 / 社區）

React 19 + Vite + TypeScript + three.js（@react-three/fiber）。界面為簡體中文、Figma 風格淺色主題，桌面 / 平板 / 手機三套佈局。

## 運行

```bash
cd frontend
npm install
npm run dev          # 默認 mock 模式：不需要任何後端，數據存在 localStorage
npm test             # vitest：mock 後端、需求卡鎖定、候選方案、幾何朝向
npm run build
```

- 打開 `http://localhost:5173/?demo=1` 自動以演示賬號登錄（或用 `demo@forma.dev / forma1234`）。
- `/w/demo-bracket` 是預置的演示零件。

### 連接真實後端

```bash
VITE_API_MODE=http npm run dev
```

Vite 代理：`/api/agent` → `backend/`（默認 `http://localhost:8787`，`FORMA_AGENT_URL` 可改），其餘 `/api`、`/.well-known` → `platform/`（默認 `:8788`，`FORMA_PLATFORM_URL`）。開發模式（`npm run dev`）下也可用 `?api=mock` / `?api=http` 切換（記在 localStorage）；生產構建只認 `VITE_API_MODE`。

## 接口

| 契約 | 前端實現 |
|---|---|
| `docs/api.md`（agent 後端） | `src/api/types.ts`（逐字段對應）、`src/api/httpWorkbench.ts`（REST + SSE，斷線重連）、`src/api/mock/mockWorkbench.ts`（瀏覽器內模擬 agent） |
| `docs/platform-api.md`（賬號、作品、社區） | `src/api/platformTypes.ts`、`src/api/httpPlatform.ts`（路徑集中在 `PLATFORM_PATHS`）、`src/api/mock/mockPlatform.ts` |

Access token 只存在內存；刷新令牌是 platform 的 httpOnly cookie，頁面加載和 401 時調用 `/api/auth/refresh`。SSE 通過 `?access_token=` 鑑權。後端 GLB 為標準 glTF（米、Y 向上），視口轉為 Z 向上毫米。

## 目錄

```
src/
  api/                 契約類型、HTTP 適配器、mock 後端
  store/               zustand：workbench（項目、SSE 事件、對話、版本）、auth、toast
  components/viewer/   3D 視口（問題高亮、點選孔/零件、觸控手勢、打印床）、共享離屏縮略圖
  components/workbench/工作台面板：頂欄、需求卡、對話與步驟日誌、參數、打印檢查、代碼、版本帶、方案對比、導出、打印反饋
  pages/               工作台、登錄註冊、我的作品（回收站、版本、導入導出）、社區、作品詳情、收藏、個人主頁、設置、審核
  three/               mock 幾何（L 形支架）與 STL/GLB 導出
```

## 多設備

- 桌面 ≥ 1200 px：需求卡 + 對話 | 3D 視口 + 版本帶 | 參數 / 檢查 / 代碼。
- 平板 768–1199 px：對話 | 視口，右側面板改為滑出抽屜。
- 手機 < 768 px：視口在上，下方分段切換 對話 / 參數 / 檢查 / 代碼 / 版本；頂欄操作收進「⋯」；平台頁面用底部標籤欄，彈窗變底部抽屜。
- 觸控：單指旋轉、雙指縮放 / 平移；粗指針設備觸控目標 ≥ 44 px。

## mock 模式能做什麼

mock 用規則解析中文指令模擬 agent（只會做 L 形支架）：`孔改成 M5`、`立板高 60`、`加兩條加強筋`、`加厚`、`長 120`、`給我 3 個方案`，以及「讓 AI 修復」。鎖定的尺寸會被拒絕修改。mock 導出只支持 STL / GLB，3MF / STEP 需要真實的 forma-worker。強度相關提示都是經驗規則，界面標明「未經計算」。
