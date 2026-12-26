<p align="center"><img src="showcase/icon-1024.png" width="128" alt="Unfold"></p>

<h1 align="center">Unfold</h1>

<p align="center"><b>翻開你想學的所有知識</b></p>

<p align="center">用你電腦上的 <a href="https://docs.anthropic.com/en/docs/claude-code">Claude Code</a> 當家教：問一個問題，它會一步一步展開成一堂配有互動視覺的課。</p>

![Unfold 首頁](showcase/home.png)

## 功能

- **逐步互動視覺**：每堂課都是一段段短講解，搭配同步變化的視覺：
  - **函數圖**：Mafs 座標平面，參數會動畫變化，可以拖曳點，並有切線、面積、黎曼和與即時數值。
  - **逐步圖解**：一張圖隨著講解一筆一筆長出來，新出現的地方會亮一下。
  - **視覺元件組**：內建互動圖表、流程圖、系統架構圖、時間軸、比較、重點卡、文本註解、逐步程式追蹤與隨堂測驗。
  - **自訂互動視覺**：為物理、化學、生物、幾何與機構原理現場寫成，用內建的滑桿、拖曳、座標軸等零件組成，在 sandbox 裡執行，先試跑過才給你看。
- **不確定就先問**：程度、要多深、要不要練習，家教拿不準時會問你，而不是套固定的流程。也可以規劃好多章節的課程，一章一章寫出來。你的學習設定只有你自己能改。
- **隨堂測驗**：選擇、填空、簡答、配對四種題型。數字答案容許單位、分數和誤差寫法；開放式的簡答交給 Claude 批改。每次作答都會記下來。
- **錯題複習**：從側欄或指令選單進入。答錯的題目立即加入，答對後依序隔 1、3、7、16、35 天再考，連續答對六次後移出錯題清單。
- **間隔複習**：答過的題目會在快忘記時回來再考一次。答對就隔更久（1、3、7、14 天，一路到 120 天），答錯隔天再考；到期的題目會出現在首頁，不用連 Claude 也能複習。
- **家教的工具**：查網頁、讀整篇網頁、用計算機驗算數字，並能讀你的作答紀錄來決定接下來怎麼教（只讀，不會自動調整難度）。
- **參考資料夾**：附上本機的專案或文件資料夾（也可以直接拖進視窗），課程會照你的檔案來教。只能讀、不能寫，並標出引用的來源。
- **接著追問**：在同一堂課裡繼續問，會接續原本的對話，並自動決定要開新章節、延伸目前的視覺，還是用文字回答。
- **在旁邊問**：選取看不懂的幾個字（講解或圖上的都行），直接在旁邊問，不打斷課文；也能只標記起來。
- **換我講**：不看內容，用自己的話講一遍。Claude 會畫出你腦中的模型，有錯就在旁邊畫修正後的，可以收進首頁的「思維模型」。
- **遠端存取**：在設定裡開啟後，手機、平板或另一台電腦用瀏覽器就能連回這台電腦使用 Unfold（可以安裝成 PWA），功能和桌面版一樣：生成課程、追問、附上這台電腦上的資料夾，或從手機上傳檔案。所有裝置看到的是同一份課程，進度即時同步。
- **自動更新**：有新版本時，app 會提示你一鍵更新並重新啟動。
- **離線字型**：內建 SweiInter（Inter 加獅尾黑體）和 DM Mono，切片後只載入用到的字。

| 圖隨著講解一步步長出來 | 換我講：畫出你的想法和修正後的樣子 |
| --- | --- |
| ![斜拋課程](showcase/lesson.png) | ![換我講](showcase/retell.png) |
| **在旁邊問，不打斷課文** | **深色模式** |
| ![旁註](showcase/note.png) | ![深色模式的月相課程](showcase/lesson-dark.png) |

## 安裝

1. 先安裝並登入 [Claude Code](https://docs.anthropic.com/en/docs/claude-code)：在 PowerShell 執行 `irm https://claude.ai/install.ps1 | iex`，再執行一次 `claude` 完成登入。
2. 到 [Releases](https://github.com/tavricccc/unfold/releases/latest) 下載 `Unfold-<版本>-x64-setup.exe` 並安裝（目前只支援 Windows，免系統管理員）。
3. 打開 Unfold，問第一個問題。之後有新版本時，app 會提示你更新。

還沒裝好 Claude Code，或只是想先看看？首頁的「看範例課程」會加入九堂在 app 裡做好的課，放在側欄的「範例課程」資料夾，不用登入也能一步一步播放、拖曳視覺、作答：

| 課程 | 可以看到什麼 |
| --- | --- |
| 月相 | 拖動月球看亮面怎麼變、追問接著延伸、標記和旁註、「換我講」講錯和改對的兩次 |
| 斜拋 | 逐步長出的圖、會動的函數圖、算式寫在圖旁 |
| 疫苗與免疫記憶 | 逐步圖解、配對題 |
| 從頭學懂二次函數 | 一整套八章的課程 |
| 二分搜尋 | 程式一行一行執行、追問開新章節 |
| 按下 Enter 之後 | 訊息往返的圖、圖表、引用一句話來追問 |
| 工業革命為什麼從英國開始 | 關係圖、比較、時間軸 |
| 《學而》首章 | 原文註解、用文字回答的追問 |
| 冰塊為什麼會浮 | 圖解、自訂動畫、函數圖 |

安裝檔目前沒有程式碼簽章，Windows SmartScreen 可能會跳出警告，按「其他資訊 → 仍要執行」即可。

## 示範版

沒有 Claude 帳號也能看做好的課：`bun run build:demo` 會在 `app/dist-demo` 產生一個靜態網站，放到任何靜態主機即可。示範版只播放課程，不能發問。

要放進自己做的課，先在 app 裡做好課程，再執行 `bun tools/demo.ts <課程資料夾或匯出的 .json> [課程 id …]`。它會寫出 `app/demo/lessons.json`，並拿掉本機路徑、session、學習設定和作答紀錄。沒有這個檔案時，示範版會用內建的九堂範例課程。

## 參賽版

`bun run build:contest`（在 `app/` 執行）會建置一個安裝檔：第一次打開、課程庫還是空的時候，自動放好九堂範例課。其他功能和一般版相同。

## 遠端存取

1. 在 Unfold 的「設定 → 遠端存取」設定密碼，再打開「讓其他裝置連進來」。Unfold 只在 `127.0.0.1:4317`（可以改連接埠）提供服務。
2. 用 [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) 或 Tailscale 等工具，把公開網址指到 `http://127.0.0.1:4317`，並把這個網址填進「公開網址」。
3. 在手機打開這個網址，用剛才的密碼登入，再「加入主畫面」。

遠端裝置可以讓這台電腦上的 Claude Code 讀檔案，所以除了 Unfold 的密碼，建議在 tunnel 前面再加一層身分驗證（例如 Cloudflare Access）。金鑰、憑證、瀏覽器設定檔等路徑不會出現在遠端的檔案瀏覽，也不能被附上。改密碼或按「登出所有裝置」會讓所有已登入的裝置失效。

## 開發

開發需要 [Node.js 24](https://nodejs.org/) 和 [Bun](https://bun.sh/)。安裝版內建 Electron 和 Node.js。

```sh
cd app
bun install
bun run desktop       # 建置並啟動 Electron 桌面版
bun run dev           # 只在瀏覽器預覽介面，使用錄好的範例課程，不需要 Claude
bun run dev:demo      # 以示範版模式預覽
bun run check         # 執行檢查
bun run test:desktop  # 資料、Git、遠端服務與 AI 子程序測試
bun run smoke         # 在隔離目錄啟動 Electron 並測試範例課程
bun run dist          # 在 Windows 建置安裝檔到 artifacts/
```

## 發佈新版

1. 更新 `app/package.json` 的 `version`，確認比已發佈版本新。
2. 推送對應的版本標籤，例如 `v0.3.0`。GitHub Actions 會在 Windows 測試、打包並建立發佈草稿。
3. 確認草稿有安裝檔、對應的 `.blockmap` 和 `latest.yml`。正式發佈後，Windows Electron 版才會提示更新。

從舊版 Tauri 首次切換到 Electron 時，請先關閉舊版，再手動安裝新版。兩版的自動更新格式不同。Windows 版沿用 `%APPDATA%\app.unfold.desktop` 和原有課程庫設定，無須匯入。側欄、欄寬等只存在舊視窗的偏好會回到預設值。請勿同時執行兩版編輯同一份課程。

## 專案結構

- [`app/`](app/)：桌面程式（Electron + React + Vite）與 Claude Agent SDK sidecar。架構細節與快捷鍵見 [`app/README.md`](app/README.md)。
- [`showcase/`](showcase/)：截圖、視覺元件範例、製作範例課程的指令（`lessons/author.ts`），以及用程式渲染的產品影片（[`showcase/video/README.md`](showcase/video/README.md)）。

## 未來展望

- **跨平台**：目前提供 Windows 安裝檔，macOS 設有從原始碼打包的流程。後續規劃 macOS 簽章安裝檔、自動更新及 Linux 版。手機和平板現在已經能透過遠端存取用瀏覽器上課。
- **更多題型與批改**：排序題、圖上作答，以及讓 Claude 對簡答給出逐點回饋。

## 第三方素材

- **圖示**：[Lucide](https://lucide.dev) 的子集（ISC License；部分來自 Feather，MIT License）。
- **字型**：SweiInter（[Inter](https://github.com/rsms/inter) 加[獅尾黑體](https://github.com/max32002/swei-sans)）、[DM Mono](https://fonts.google.com/specimen/DM+Mono)（SIL Open Font License 1.1）。

## 授權

[MIT](LICENSE)
