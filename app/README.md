# Unfold

個人互動家教。你問一個問題，電腦上的 Claude Code（透過 Agent SDK）寫出課程腳本，app 再配合互動元件一步一步播放。

## 執行

```sh
bun install
bun run desktop
```

開發需要 Node.js 24 和 Bun。生成課程需要先安裝並登入 Claude Code、Antigravity 或 Codex ACP 對應的 CLI。範例課程可離線使用。

### 建置與測試

- `bun run test:desktop` 執行課程資料、Git 同步、遠端存取及生成流程測試。生成測試用本機模擬程式，無須付費呼叫模型。
- `bun run smoke` 在暫存目錄執行 Electron，載入九堂範例、播放月相、檢查沙箱隔離、設定、遠端登入及子程序。開發時可用 `UNFOLD_DATA_DIR` 指定獨立的課程資料目錄。
- `bun run pack` 產生解開的程式。Windows 上可接著執行 `bun run smoke:packaged`，用 Electron 載入實際的 `app.asar` 和旁邊的 `agent.cjs`。
- `bun run dist` 在 Windows 產生 `artifacts/Unfold-<version>-x64-setup.exe`（NSIS，安裝在使用者目錄）。`bun run build:contest` 建置預載範例、不檢查更新的參賽版。
- `tools/desktop.mjs` 用 esbuild 打包主程序、預載腳本和獨立 AI 程序。AI 程序透過 Electron 內建的 Node.js 執行，使用本機 CLI。

字型內建在 `src/fonts`：介面和內文用 SweiInter（Inter 加獅尾黑體，依 unicode-range 切片），程式碼用 DM Mono。`FONT_DIR=<放 SweiInter .ttf 的資料夾> bun tools/fetch-fonts.ts` 會重新產生（需要裝有 fonttools 和 brotli 的 Python）。

`bun run check` 同時執行所有 `tests/*.check.ts`：運算式、串流解析器、視覺元件組（含測驗題型與答案比對）、參考資料夾、畫面與邊寫邊播，以及計算機、學習紀錄和示範課程去個資的檢查。

需要瀏覽器的檢查另外執行（用 headless Edge，不會開視窗）：`bun tests/parts.browser.ts` 實際拖曳、按鍵、換步驟來測 JSX 零件；`bun tests/trial.browser.ts` 確認試跑抓得到壞掉的視覺、不誤報好的；`bun tests/app.browser.ts` 打開實際介面（示範版）確認課程放得出來；`bun tests/look.ts <資料夾>` 把 `tests/visuals/` 的視覺拍成亮色和深色截圖。`eval/run.ts --trial` 會讓評測也經過試跑。

單獨執行 `bun run dev` 會在瀏覽器開啟介面，使用錄好的範例課程（`src/preview.ts`）和假的生成器，方便不靠 Claude 調整版面。

示範版（`src/demo.ts`）：`bun run build:demo` 以 `VITE_UNFOLD_DEMO=1`（`.env.demo`）建置到 `dist-demo`。它用同一個瀏覽器假後端，但只放 `demo/lessons.json` 裡的課程（沒有時用範例課程），會呼叫 Claude 的動作都改成提示怎麼取得 app。`tools/demo.ts` 從課程資料夾或匯出檔產生這個檔案，去個資的規則在 `src/publicRecord.ts`。

## 架構

- `sidecar/agent.ts`：從 stdin 讀 NDJSON（第一行是問題，之後接收畫面試跑結果），以 NDJSON 輸出事件（`status`、`session`、`partial`、`trial`、`lesson` / `part`、`note`、`retell`、`error`）。它用自訂系統提示呼叫 Agent SDK，所有回答共用一個 JSON schema（`sidecar/prompt.ts`），並提供幾個工具：`read_chapter` 讀取某一章目前的樣子（步驟和編輯後的視覺）、`calculate` 驗算數字（`sidecar/calc.ts`，用 `expr.ts` 的解析器）、`get_progress` 讀這堂課或整個課程庫的作答紀錄（`sidecar/progress.ts`，只讀；課程資料夾由 app 以 `UNFOLD_LESSONS_DIR` 傳入），另外還有 WebSearch 和 WebFetch。系統提示寫的是教學原則（說明為什麼、舉具體例子、數字要查證、拿不準就問學生），不規定章節流程、題數或難度。帳號問題（未登入、付款、帳號暫停）會轉成看得懂的說明。
- 新課程可以先發問：當範圍、呈現方式或學生程度會影響課程時，Claude 會以 `ask` 回答（1 到 4 題，附選項）。課程停在 `asking`，學生選選項、自己打字或略過，答案會接續同一個 session。首頁的「先問我」會要求 Claude 一律先問；沒開時由它自己判斷。
- 整套課程：Claude 以 `course` 回答新課程，列出 2 到 8 章的大綱，sidecar 再在同一個 session 裡逐章寫出。每章寫好就馬上出現（第一章是課程本身，其餘是 `more` 裡的課程部分）；中途停止或失敗的課程會從下一章接著寫（`continue_course`）。
- 參考資料夾：首頁的「參考資料夾」（或把資料夾拖進視窗）會把資料夾附到新課程上，可以是要解說的專案，也可以是要拿來教的文件。資料夾在這堂課裡固定不變（課程檔裡的 `refs`）。Claude 會多拿到 Read、Glob 和 Grep，由 PreToolUse hook 和 `canUseTool` 限制在這些資料夾內（`sidecar/refs.ts`），系統提示也會多一段要求先讀再教、並註明檔案。回答時讀過的檔案會存成 `sources`，顯示在回答下方。
- 畫面與字框：視覺寫在步驟上。每一章的第一步用 `scene` 開一個畫面，之後的步驟都在這個畫面上播放，直到某一步再開新的畫面（例如換個情境、放大某個部分、最後的總整理）。每個畫面的步驟各自從 0 開始編號。開畫面的步驟會附上 `task`（現在要看什麼、試什麼）；任何一步都可以附 `board`，由介面在視覺旁邊寫出算式和關鍵數值，同一個畫面裡會延續到後面的步驟。舊的課程只有一個 `widget`，照原本的方式播放。
- 每次追問都會選一種模式：`chapter`（新章節，有自己的畫面）、`extend`（在正在讀的章節加步驟：接著最後一個畫面編號，JSX、HTML 和 sketch 用尋找取代來改，或開一個新畫面）或 `text`（只用文字回答）。章節標題由 Claude 決定，學生可以改名。
- 追問會接續課程的 Claude Code session（課程檔裡的 `session`），讓 Claude 記得自己先前的回答，prompt cache 也能持續命中。同樣的原因，同一堂課的系統提示和工具列表不會改變。session 無法接續時，sidecar 會根據課程大綱開一個新的。session 存在 app 資料夾的 `sessions` 底下。
- `src/chapters.ts`：課程檔如何解讀成章節、項目、畫面和字框，介面和 sidecar 共用。生成中的章節也會照同樣方式解讀，只包含已經能播的步驟。
- `electron/agent.ts`：啟動 sidecar，把課程以 JSON 存在 app 資料夾（附每次生成的花費），並向介面送出 `lesson-event`。
- `sidecar/partial.ts`：在回答串流時解析寫到一半的內容，讓標題和步驟（或回覆文字）一寫出來就出現在介面上；sketch 還在串流、且尚未有可播步驟時，也會切出結構完整的預覽 SVG（`sketching`，最多每 400ms 一次 且有新元素完成才更新），由 `src/widgets/SketchDraft.tsx` 在同一個 sandbox iframe 內以 `postMessage` 原地淡入。
- 畫面試跑（`sidecar/trial.ts`、`src/trial.ts`）：當 `UNFOLD_TRIAL=1`（由桌面 app 設定），`html` 和 `jsx` 視覺在交給學生前，會透過獨立的本機事件 `visual-trial` 送到主視窗的隱藏 sandbox iframe（`allow-scripts`、無網路 CSP）逐一試跑所有步驟，回報執行錯誤以及 SVG 文字裁切／重疊問題，再交給 sidecar 既有的單次修正（`trial_result` 只限本機視窗，不寫入課程檔也不轉送遠端裝置）；修正後若仍有試跑問題則記錄到 stderr 並照常顯示。串流中的草稿也會先非同步試跑，通過前不標為 `ready`。
- 邊寫邊播：新的一章還在寫時，sidecar 會在草稿裡標出前幾步已經完整、檢查過，可以播放（`ready`，判斷在 `sidecar/check.ts` 的 `playableSteps`）。一步要等下一步開始寫才算完整。用 reveal 逐步顯示的元件組畫面，要等它的步驟全部寫完才播，否則之後才出現的東西會一開始就看得到。學生可以先看前幾步，後面的邊寫邊加進來；追問開的新章節一可以播就會跳過去。
- `src/`：React 介面。元件在 `src/widgets/`：
  - `BubbleSort`：內建。
  - `Plot`：Mafs 座標平面，由 Claude 以參數加項目描述（function、area、riemann、tangent、point、vector、segment、polygon、text）。步驟會讓參數動畫變化；運算式經過 `expr.ts` 裡的小型解析器，從不使用 `eval`。
  - 視覺元件組（`src/kit/runtime.js`）：sketch（Claude 畫的一張 SVG，用 `data-step` 隨步驟長出來，樣式只用元件組的 class；`check.ts` 會先檢查步驟編號、圖示和文字有沒有疊在一起）、chart、diagram（也包含流程圖，靠節點形狀：terminal、decision、io、store）、architecture（以帶標籤的連線串起的元件群組）、timeline、compare、points、passage、code、quiz。quiz 有選擇、填空、簡答、配對四種題型；填空和簡答用 `src/kit/answer.js` 比對（全半形、大小寫、標點、數字的分數與誤差）。沒有標準答案的簡答會交給 Claude 批改。每題的作答、次數和時間存在課程檔的 `quiz` 裡。
  - JSX 視覺：現成視覺都不適合時，Claude 用 JSX 寫一個 `App`，由現成零件組成（滑桿、選項、拖曳、座標軸、曲線、並排的畫面與元件組，在 `src/kit/parts.js`）。零件負責外觀、拖曳、鍵盤操作和換步驟時的動畫。sidecar 寫好就編譯（`sidecar/jsx.ts`，Sucrase），課程檔同時存原始碼 `jsx`（追問時修改用）和編譯後的 `js`（介面執行用），播放時直接使用編譯結果。畫面更新用 Preact，打包成 `src/kit/preact.js`；升級後執行 `bun tools/build-preact.ts` 重新產生。
  - `HtmlWidget`：在 sandbox iframe 裡執行元件組、JSX 視覺，以及舊課程裡 Claude 手寫的 HTML，透過 `postMessage({ type: 'step', index, animate })` 驅動。整頁的內容由 `src/kit/doc.ts` 的 `frameDoc` 產生。
- 旁註與標記：選取講解或畫面上的字，可以在旁邊問，或只標記起來。回答存在課程檔的 `notes`，不進課文（`src/marks.ts` 用 CSS Highlight API 上色）。
- 換我講（`src/views/RetellView.tsx`）：學生不看內容講一遍，Claude 畫出他講的模型，有錯才再畫修正後的。存在 `retells`，收藏的會出現在首頁「思維模型」。
- 教法和互動的取捨記在 [`docs/design-decisions.md`](docs/design-decisions.md)。
- 錯題複習沿用課程的 `review` 紀錄，以 `missedBox` 記住錯題進度。每次重試都會存檔，答錯立即重排，連續答對六次後移出錯題清單。
- 間隔複習（`src/review.ts`、`src/views/ReviewView.tsx`）：從課程裡的作答紀錄算出今天到期的題目，不另外建題庫。每題最近一次複習存在課程檔的 `review`，位置和 `quiz` 一樣（`章-版本` 底下的題目 id）。一次最多 20 題；答錯的會在這次最後再出現，但只有第一次作答決定下次的日期。沒有標準答案的簡答要靠 Claude 批改，所以不列入。`review_lessons` 只回傳有作答紀錄的課程，並去掉複習用不到的視覺。
- 刪除或重寫章節時，`electron/store.ts` 會把後面章節的作答、複習紀錄、章名和追問位置一起移動；被刪掉或重寫的題目，紀錄也跟著移除。它判斷章節和畫面的方式必須和 `src/chapters.ts` 一致。
- 課程資料（`electron/store.ts`）：`lessons/` 和 `folders.json` 可以放在自己選的資料夾（設定 →「課程資料」，位置記在 app 資料夾的 `storage.json`）。換位置時會把新位置沒有的課程複製過去，不覆寫，舊的檔案留在原處。session、暫存圖片和遠端存取設定仍留在 app 資料夾，屬於這台電腦。偏好設定（學習者設定、模型、思考深度、先問我、主題、強調色、字級、減少動態）存在課程資料夾的 `settings.json`，跟著 git 同步，遠端裝置也用同一份；側欄、欄寬這類版面設定留在各裝置的 localStorage。設定一改就寫入（400ms 防抖），其他視窗、裝置或 git 拉取後會收到 `settings` 事件重新讀取。資料夾可以設成 git 儲存庫，用系統的 `git` 提交、拉取（`rebase --autostash`，有衝突就整個還原）、推送或一鍵同步。課程可以整批或單堂匯出成 JSON（`format: "unfold-lessons"`），匯入時一樣的課程略過，內容不同的另存一份新 id。
- 範例課程（`src/samples.ts`）：把 `samples/` 裡的九堂課包成匯出格式，用 `import_samples` 存進課程資料夾的「範例課程」資料夾。已經存在的範例不會被覆寫（學生可能已經讀到一半）。首頁在找不到 Claude Code 或還沒有任何課程時提供這個入口，讓沒登入的人也能先試。這些課（連同追問、旁註、標記和複述）是用 `showcase/lessons/author.ts` 透過真正的 sidecar 做出來、再逐課校對的；`tests/samples.check.ts` 檢查它們能播、旁註的字還在課文裡、沒有本機資料，而且合起來涵蓋各種視覺、題型和追問方式。
- 安全：`electron/main.ts` 限制來源與桌面指令，`electron/preload.ts` 提供隔離的通訊介面。遠端服務 `electron/remote.ts` 只開放部分指令；sandbox iframe 另有自己的 CSP，不能連網。
- 更新：啟動時用 `electron-updater` 檢查 GitHub Releases 的 `latest.yml`，有新版就提示安裝並重新啟動。
- 停止：輸入框的停止鍵會結束整個 sidecar 程序樹。

課程裡的按鍵：→ 或 Enter 下一步，← 上一步，PageDown / PageUp 下一章或上一章。步驟還在動畫時按下一步，會先把動畫跑完。雙擊章節標題（或點鉛筆）可以改名。
