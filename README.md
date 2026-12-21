# 父子西洋棋（本機網頁版第一版）

個人／父子共用的西洋棋網頁程式。原生 HTML／CSS／JavaScript ES modules，無框架、無建置工具、無後端。

## 本機啟動

不要直接雙擊 `index.html`；瀏覽器會阻擋 ES module 與 Web Worker 的本機檔案載入。請在此目錄啟動靜態伺服器：

```bash
cd ~/workspace/kite-chess
python3 -m http.server 8766
```

然後在瀏覽器開啟：

```text
http://127.0.0.1:8766/
```

也可以用：

```bash
npm start
```

`npm start` 只是執行同一條 Python 靜態伺服器指令，本專案沒有 npm 相依套件。

## 功能

- 人機對弈、雙人同裝置；執白／執黑；手動翻轉棋盤。
- 五級電腦難度：Lv1／Lv2 以 MultiPV 候選步、容許落差與失誤冷卻弱化；Lv3／Lv4 用 Stockfish Skill Level；Lv5 不弱化。
- 爸爸／兒子兩個固定設定槽，各自保存難度、模式、執色、提示與翻轉偏好；爸爸預設 Lv1。
- 選子、合法步提示、吃子、王車易位、吃過路兵、升變選子、悔棋、重開、認輸。
- 將死、逼和、三次重複、五十步、子力不足判定。
- 棋盤座標、回合／將軍狀態、吃掉棋子與子力差、SAN 走法紀錄、最後一步起訖標示、電腦走子滑動動畫（支援 `prefers-reduced-motion`）。
- 建議步箭頭＋一行 PV；雙人模式預設關閉提示，是否允許須開局前決定，開局後鎖定。
- 自動保存目前一盤與設定到 `localStorage`，重新整理後還原；壞資料會容錯重置。
- 引擎載入失敗時雙人模式仍可玩，人機模式顯示錯誤與重試按鈕。

## 架構

```text
index.html
css/styles.css
js/app.js       畫面流程與事件
js/game.js      chess.js 規則封裝、狀態、保存格式
js/engine.js    Stockfish Worker/UCI、難度選步、搜尋序列化與取消
js/board.js     棋盤渲染、座標、箭頭、動畫
js/storage.js   localStorage、父子設定槽、容錯
vendor/         chess.js 與 Stockfish lite-single
assets/pieces/  Cburnett 棋子 SVG
licenses/       chess.js BSD-2-Clause 與 GPL-3.0 全文
tests/          Node 內建測試
```

棋局保存初始 FEN＋完整 UCI 走法歷史＋模式／設定；還原時以 chess.js 重播，保留悔棋與三次重複判定。Stockfish 在 Web Worker 中以 UCI 溝通；同一時間只跑一項搜尋，AI 走子優先於建議步；取消時送 `stop` 並等待該次 `bestmove`，2000ms 逾時才 terminate 並重建 Worker。

## 測試

```bash
npm test
```

測試涵蓋規則、特殊走法、和棋判定、保存還原、父子設定隔離、雙人提示鎖定、翻轉座標、難度分類／冷卻／Mate 處理、引擎取消與逾時重建（mock Worker）。

## 已知限制

- **沒有 PWA**：依 2026-12-21 範圍修正，本版不含 manifest、Service Worker、安裝按鈕或離線快取；手機可用瀏覽器開啟操作，但不宣稱可安裝或離線。
- 只保存目前一盤，不做多盤管理、帳號、雲端同步或線上對弈。
- 不含開局庫、ECO 開局名稱、讓子、危險提醒、殘局練習、一步殺或完整教學模式。
- Lv1／Lv2 參數來自 PoC 起始值，梯度偏陡；真人手感需父子實玩校準。
- 瀏覽器 Worker 與手機實機載入／思考時間需在目標裝置驗證。
- NNUE lite 模型作者 Chris Bao（sscg13）背景無法確認，詳見 `THIRD_PARTY_NOTICES`；不能宣稱非紅供應鏈全面查證完成。
- 公開部署前仍須決定 repo 公開／私人、自有程式碼授權邊界，並準備 GPL 對應原始碼包。

## 第三方元件

見 `THIRD_PARTY_NOTICES` 與 `licenses/`。
