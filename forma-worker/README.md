# forma-worker

無狀態、沙箱化的 [forma](https://github.com/wrong-nebula/forma) 求值服務。agent 後端（`backend/`）把**完整腳本 + 參數覆蓋**發過來，worker 在全新的 `Scene` 上從頭跑一遍，返回測量結果、參數、打印檢查、渲染圖或導出文件。worker 不保存任何狀態，版本、分支、需求卡都由後端管理。

- forma 版本：固定在提交 `48d3a9879a6b3662c47b7647edee0e91d1ef3d6c`（v0.4.6），見 `Cargo.toml`。
- 許可證：forma 是 GPL-3.0-or-later，本服務鏈接了 forma，因此同樣是 GPL-3.0-or-later。

本文件是 **agent 後端 ↔ forma-worker 的接口契約**（`docs/worker-api.md` 指向這裡）。

## 運行

```bash
# 本地
cargo run --release                      # 監聽 0.0.0.0:8090
cargo test --release                     # 29 個測試（含子進程沙箱、超時、內存超限）

# Docker（推薦的生產參數）
docker build -t forma-worker forma-worker/
docker run --rm -p 8090:8090 \
  --read-only --cap-drop=ALL --security-opt no-new-privileges \
  --pids-limit=128 --memory=4g forma-worker
```

| 環境變量 | 默認 | 說明 |
|---|---|---|
| `FORMA_WORKER_BIND` | `0.0.0.0:8090` | 監聽地址 |
| `FORMA_WORKER_MEMORY_MB` | `2048` | 每個求值子進程的地址空間上限 |
| `FORMA_WORKER_MAX_TIMEOUT_MS` | `30000` | 請求可設的 `timeout_ms` 上限 |
| `FORMA_WORKER_CONCURRENCY` | CPU 核數 | 同時運行的求值子進程數，超出的請求排隊 |
| `FORMA_WORKER_MAX_QUEUE` | 4 × 並發數 | 最多排隊的求值請求數；隊列滿時直接返回 503 `busy`（不讀請求體） |
| `FORMA_WORKER_QUIET` | 未設 | 設置後不打印訪問日誌 |

## 沙箱

每個會求值的請求（eval / query / render / print/check / export）都在**本二進制的一個新子進程**裡執行（`forma-worker __job <endpoint>`），請求體經 stdin 傳入，結果經 stdout 傳回。一個請求出問題只會殺死它自己的子進程：

| 防護 | 做法 | 觸發時的響應 |
|---|---|---|
| 牆鐘超時 | 父進程到時 SIGKILL 子進程 | 504 `timeout` |
| CPU 時間 | `RLIMIT_CPU` = 超時 + 2 s | 504 `timeout` |
| 內存 | `RLIMIT_AS` = `FORMA_WORKER_MEMORY_MB` | 507 `resource` |
| 棧溢出 / 深遞歸 | 64 MB 棧的工作線程；forma 自身限制宏遞歸 16 層 | 507 `resource` 或 422 `eval` |
| 寫文件 | `RLIMIT_FSIZE = 0` | — |
| 讀主機文件 | `Scene.allow_fs_import = false`，`load()` 只能讀請求裡上傳的 `assets` | 422 `eval` |
| 其他 | 清空環境變量、cwd `/`、`RLIMIT_NOFILE = 32`、`RLIMIT_CORE = 0`、`PR_SET_NO_NEW_PRIVS`、`oom_score_adj = 1000`（OOM 時先殺子進程而不是服務本身） | — |
| 路徑參數 | 沒有任何接口接受文件路徑；導出文件名只允許 `[A-Za-z0-9_-]` | — |

容器層再加：非 root 用戶（uid 10001）、只讀根文件系統、去掉所有 capabilities、`--pids-limit`。worker 本身不需要出站網絡，部署時應放在只有後端能訪問的內部網絡裡。

此外 forma 自身還有限制：每個零件最多 200 000 面、每個腳本最多 4 096 條語句、列表推導最多 512 項。

## 約定

- **單位**：腳本默認單位是 **mm**（forma 自身默認是 m）。腳本裡寫 `units("m")` 或請求傳 `unit` 可以改，但**所有輸出的長度、體積、檢查、截面 z、DFM 結果都換算成 mm**。`source_unit` 返回腳本實際使用的單位。
- **參數**：頂層 `名稱 = 數字  # [min..max, step=s] 單位: 說明` 會被抽成參數（forma-cad `extract_params`）。`overrides` 中的名稱必須存在且在範圍內，否則 422 `bounds`。
- **script_hash**：`sha256(script + "\0" + JSON(overrides 按鍵排序))`，後端可用於緩存和版本校驗。
- **GLB**：標準 glTF（米、Y-up），每個節點名 = 零件名，前端點擊可映射回零件。
- **多零件**：零件 = 腳本裡不以 `_` 開頭的賦值；實例（`inst`）在輸出前會展開成獨立零件。

## 公共請求體（Rev）

所有求值接口都接受以下字段，再加上各自的字段：

```jsonc
{
  "script": "w = 60  # [20..120, step=1] mm: 寬度\nbody = box(w, 40, 20, z0=0)",
  "overrides": { "w": 80 },        // 可選
  "unit": "mm",                    // 可選，默認 mm
  "strict": false,                 // 可選，true 時 forma 拒絕產生非流形的語句
  "assets": { "part.stl": "<base64>" }, // 可選，最多 16 個，共 12 MB；供 load("part.stl")
  "timeout_ms": 10000              // 可選，默認 10000，範圍 50..FORMA_WORKER_MAX_TIMEOUT_MS
}
```

腳本最大 256 KB，請求體最大 24 MB。

## 錯誤

所有錯誤都是 JSON：`{ "ok": false, "error": "說明", "kind": "...", "line"?: 3 }`

| HTTP | kind | 含義 |
|---|---|---|
| 400 | `bad_request` | JSON 格式錯、缺字段、未知打印機/材料、格式不支持、超出大小限制 |
| 413 | `bad_request` | 請求體超過 24 MB |
| 404 | `bad_request` | 沒有這個接口 |
| 422 | `eval` | 腳本語法或求值錯誤、腳本沒產生零件、`load()` 讀磁碟被拒；有行號時帶 `line` |
| 422 | `bounds` | 參數覆蓋未知或越界 |
| 422 | `query` / `render` / `print` / `export` | 求值成功但後續步驟失敗（如零件名不存在） |
| 504 | `timeout` | 超時被殺 |
| 507 | `resource` | 內存超限、棧溢出 |
| 500 | `internal` | worker 子進程崩潰或 forma panic |
| 503 | `busy` | 求值隊列已滿，帶 `Retry-After: 1`，稍後重試 |

## 接口

### `GET /health`

```json
{ "status": "ok", "version": "0.1.0", "forma_rev": "48d3a98…",
  "limits": { "memory_mb": 2048, "max_timeout_ms": 30000, "concurrency": 4 } }
```

### `GET /v1/spec?topic=&format=`

`text/plain`。不帶參數返回 Forma-Pipe 語法說明（附 worker 的 mm 約定），可直接放進 system prompt。`topic` = `deform` | `curves` | `uv` | `remesh` | `scene`；`format=gbnf` 返回 GBNF 語法。

### `GET /v1/printers`

```jsonc
{ "default_printer": "bambu_p1s",
  "printers": [ { "id": "bambu_a1", "name": "Bambu Lab A1", "tech": "fdm", "build_volume_mm": [256,256,256],
                  "default_nozzle_mm": 0.4, "min_wall_mm": …, "max_bridge_mm": …, … } ],   // 18 台
  "materials": [ { "id": "PLA", "name": "PLA", "tech": "fdm", "density_g_cm3": …, … } ] }
```

打印機 id 也接受簡寫，如 `a1`、`p1s`、`x1c`、`mk4s`、`form4`。材料 id 不分大小寫。

### `POST /v1/params`

不求值，只抽參數（在主進程裡執行，很快）。請求 `{ "script": "…" }`。

```json
{ "ok": true, "params": [ { "name": "w", "label": "寬度", "default": 60.0, "value": 60.0,
  "min": 20.0, "max": 120.0, "step": 1.0, "unit": "mm", "description": "寬度", "line": 1, "drifted": false } ] }
```

### `POST /v1/eval`

Rev 加：

| 字段 | 說明 |
|---|---|
| `checks?: Check[]` | 驗收檢查，最多 64 條，按**實測幾何**判斷（見下） |
| `glb?: boolean` | 返回 `glb_base64`，省一次 export |
| `renders?: [{ view, size?, part? }]` | 返回 `renders: [{ view, png_base64 }]`，最多 6 張 |
| `lint?: boolean` | 默認 true |

```jsonc
{
  "ok": true,
  "script_hash": "e39d22…",
  "rewritten_script": "w = 80  # [20..120, step=1] mm: 寬度\n…",   // 套用 overrides 後的腳本
  "source_unit": "mm",
  "params": [ /* 同 /v1/params，value/drifted 反映 overrides */ ],
  "parts": {
    "body": { "volume_mm3": 62439.28, "area_mm2": 11671.24, "bbox_min_mm": [-40,-20,0], "bbox_max_mm": [40,20,20],
              "size_mm": [80,40,20], "watertight": true, "components": 1, "faces": 144, "tris": 144, "non_manifold_edges": 0 }
  },
  "bbox_mm": { "min": [-40,-20,0], "max": [40,20,26.5], "size": [80,40,26.5] },
  "volume_mm3": 72039.28,
  "warnings": [],
  "lint": [ { "severity": "warning", "code": "EXTREME_ASPECT", "part": "lid", "message": "extreme aspect ratio (26.7:1 > 20.0:1)" } ],
  "checks": [ { "id": "w", "pass": true, "measured": 80.0,
                "expected": { "op": "between", "min": 79.8, "max": 80.2, "tol": 0.01 }, "message": "size.x mm: measured 80.0 → pass" } ],
  "checks_passed": true,
  "text": "OK [1.75ms] parts=2 unit=mm\n- body: …",   // forma 的觀察文本，適合給模型看
  "eval_ms": 1.98, "elapsed_ms": 3.31,
  "glb_base64": "…",          // 僅 glb:true
  "renders": [ … ]            // 僅傳了 renders
}
```

**Check**：

```jsonc
{ "id": "lock-width", "kind": "size", "part": "body"?, "axis": "x",
  "op": "between", "min": 79.8, "max": 80.2, "tol": 0.01 }
```

| kind | 測量值 | 需要的字段 |
|---|---|---|
| `size` | 包圍盒在 `axis` 上的尺寸（mm），不給 `part` 則為整個場景 | `axis` |
| `volume` | 體積（mm³） | — |
| `part_count` | 零件數 | — |
| `watertight` | 是否水密（忽略 op） | — |
| `clearance` | 零件 `a` 與 `b` 的最小間距（mm），相交為 0 | `a`, `b` |
| `min_wall` | 最薄壁厚（mm，射線法估計） | `part` 建議給 |

`op`：`eq`（|測量 − value| ≤ tol）、`le`、`ge`、`between`（min − tol ≤ 測量 ≤ max + tol）。`tol` 默認 0.01。無法求值的檢查（零件名錯誤等）會以 `pass: false` 返回，`message` 以 `check error:` 開頭，不會靜默跳過。

鎖定項應按實測幾何驗收：參數改名或改成表達式都繞不過 `size` 檢查。

### `POST /v1/query`

Rev 加 `what` 及其參數，返回 `{ ok, script_hash, text, data }`：

| what | 參數 | data |
|---|---|---|
| `summary` | — | `{ parts, bbox_mm, volume_mm3 }` |
| `part` / `features` | `part?`（默認最後一個零件） | `{ part, invariants, features: { bbox_min, size, symmetry, wall_thickness, planes[], cylinders[] } }` |
| `lint` | — | `{ clean, findings[], contacts[] }` |
| `section` | `part`, `z`（mm） | `{ z, area, perimeter, loops, bbox_min, bbox_max, size }` |
| `clearance` | `a`, `b` | `{ min_distance, intersecting, flush_contact, closest_a, closest_b, aabb_gap }` |

### `POST /v1/render`

Rev 加 `view`（`iso` 默認 | `quad` | `front` | `back` | `left` | `right` | `top`）、`part?`、`size?`（128–1024，默認 512）、`overlay?: "dfm"`（DFM 熱力圖，配合 `printer?`、`material?`）。

```json
{ "ok": true, "script_hash": "…", "view": "iso", "mime": "image/png", "data_base64": "…" }
```

### `POST /v1/print/check`

forma-print 的 DFM 檢查。Rev 加：

| 字段 | 說明 |
|---|---|
| `printer?` | 默認 `bambu_p1s` |
| `material?` | 默認該打印機技術的默認材料（FDM → PLA）；技術不符返回 400 |
| `orient?: boolean` | 自動擺放後再檢查 |
| `heatmap?: boolean`, `heatmap_size?` | 返回 `heatmap_base64`（PNG） |
| `part?` | 只檢查一個零件 |
| `options?` | `{ layer_height_mm, nozzle_mm, overhang_deg, min_wall_mm, min_clearance_mm, max_bridge_mm, infill_ratio, wall_loops, skip_wall_thickness }` |

```jsonc
{
  "ok": true, "script_hash": "…", "printable": false,
  "printer": { "id": "bambu_a1", "name": "Bambu Lab A1", "tech": "fdm", "build_volume_mm": [256,256,256] },
  "material": { "id": "PLA", "name": "PLA" },
  "report": {
    "printable": false, "printer_id": "bambu_a1", "material_id": "PLA",
    "checks": { "watertight": "pass", "wall_thickness": "pass", "overhangs": "fail", "bridges": "pass",
                "floating_islands": "pass", "bed_adhesion": "warn", "clearance": "pass",
                "build_volume": "pass", "material_and_swaps": "pass" },
    "issues": [ { "check": "overhangs", "severity": "critical", "message": "severe overhangs up to 73.1 deg …",
                  "count": 12, "affected_face_count": 12, "location_mm": null,
                  "measured_value": 73.1, "threshold_value": 45.0 } ],
    "stats": { "volume_mm3": …, "part_mass_g": 22.3, "total_time_min": 26.0, "min_wall_measured_mm": 3.0,
               "overhang_area_mm2": …, "bed_contact_area_mm2": …, "min_part_clearance_mm": 3.5, … }
  },
  "orientation": { "rotated": true, "rotation_deg": [90,0,0], "down_direction": [0,-1,0], "z_height_mm": 40,
                   "support_volume_proxy_mm3": 2495, "overhang_area_mm2": 117.6, "bed_contact_area_mm2": 1380,
                   "score": 101626.2, "candidates_evaluated": 16 },   // 僅 orient:true
  "heatmap_base64": "…"                                               // 僅 heatmap:true
}
```

`severity`：`ok` | `bed_contact` | `bridge` | `warning` | `critical`。逐面數組（`face_severities`、`affected_faces`）不返回，熱力圖已可視化它們。注意：forma-print 只做幾何檢查，不做力學/強度分析。

### `POST /v1/export`

Rev 加 `format`（`stl` | `3mf` | `step` | `glb` | `obj`）、`part?`、`printer?` / `material?`（寫進 3MF 的切片配置）、`orient?: boolean`、`filename?`（只保留 `[A-Za-z0-9_-]`，最長 64）。

成功時返回二進制文件：`Content-Type`（`model/stl`、`model/3mf`、`model/step`、`model/gltf-binary`、`model/obj`）、`Content-Disposition: attachment; filename="model.3mf"`、`X-Forma-Script-Hash`。錯誤時返回上面的 JSON 錯誤。STL/3MF/STEP/OBJ 的坐標是 mm。

## 代碼結構

| 文件 | 內容 |
|---|---|
| `src/jobs.rs` | 各接口邏輯：建 Scene、套參數、求值、換算 mm、DFM、渲染、導出 |
| `src/checks.rs` | 實測幾何驗收 |
| `src/sandbox.rs` | 子進程沙箱、資源限制、崩潰分類 |
| `src/server.rs` | axum 路由 |
| `tests/api.rs` | 接口邏輯測試（進程內） |
| `tests/sandbox.rs` | 經 HTTP 路由和真實子進程的端到端測試：超時、內存超限、並發隔離 |
