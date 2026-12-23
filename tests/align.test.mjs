import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { GameController, normalizeFenInput } from '../js/game.js';
import { LEVELS } from '../js/engine.js';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const html = read('index.html');
const css = read('css/styles.css');
const app = read('js/app.js');

test('FEN 匯入驗證：合法局面正規化，四欄簡寫也可', () => {
  assert.equal(
    normalizeFenInput('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1'),
    'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
  );
  assert.equal(
    normalizeFenInput('4k3/8/8/8/8/8/8/4K2R w K -'),
    '4k3/8/8/8/8/8/8/4K2R w K - 0 1',
  );
});

test('FEN 匯入驗證：不合法局面丟出中文錯誤', () => {
  for (const bad of [
    '',
    '不是 FEN',
    '8/8/8/8/8/8/8/8 w - - 0 1', // 沒有國王
    '4k3/8/8/8/8/8/4k3/4K3 w - - 0 1', // 黑王兩隻
    '8/8/8/8/8/8/4k3/4K3 w - - 0 1', // 國王相鄰
    '4k3/8/8/8/8/8/8/4RK2 w - - 0 1', // 非行棋方被將軍
    'P3k3/8/8/8/8/8/8/4K3 w - - 0 1', // 兵在底線
  ]) {
    assert.throws(() => normalizeFenInput(bad), /FEN|貼上/, bad);
  }
});

test('FEN 匯入正規化：對不上棋子的入堡權與吃過路兵格被拿掉', () => {
  assert.equal(
    normalizeFenInput('4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1'),
    '4k3/8/8/8/8/8/8/4K3 w - - 0 1',
  );
  // e6 格沒有剛跳兩格的黑兵（e5 空），吃過路兵格拿掉。
  assert.equal(
    normalizeFenInput('4k3/8/8/8/8/8/8/4K3 w - e6 0 1'),
    '4k3/8/8/8/8/8/8/4K3 w - - 0 1',
  );
});

test('匯入局面記譜編號沿用 FEN fullmove 與行棋方', () => {
  const blackFirst = new GameController(normalizeFenInput(
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2',
  ));
  assert.equal(blackFirst.initialTurn, 'b');
  assert.equal(blackFirst.initialFullmove, 2);
  blackFirst.move('g8f6');
  blackFirst.move('g1f3');
  assert.deepEqual(blackFirst.historySan(), ['Nf6', 'Nf3']);
  // app 記譜第一列只記黑步並標 …，編號從 2 起。
  assert.match(app, /game\.initialTurn === 'b'/);
  assert.match(app, /li\.value = moveNumber;/);
});

test('匯入／匯出介面與流程存在，非法匯入不動現局', () => {
  assert.match(html, /<h2>匯入／匯出<\/h2>/);
  assert.match(html, /id="fen-text"/);
  assert.match(html, /id="export-fen">匯出 FEN<\/button>/);
  assert.match(html, /id="import-fen">匯入 FEN<\/button>/);
  assert.ok(!html.includes('匯出棋局 JSON'), 'JSON 不做');
  // 先驗證才換局：normalize 失敗直接 return，不碰 game。
  const importFn = app.slice(app.indexOf('function importFen()'));
  const body = importFn.slice(0, importFn.indexOf('\n}\n'));
  assert.ok(body.indexOf('normalizeFenInput') < body.indexOf('game = new GameController'));
  assert.match(body, /setMessage\(error\.message\);\s*return;/);
  // 匯入後存檔、刷新、人機輪到電腦就走；雙人教學鎖定解除。
  assert.match(body, /started: false,/);
  assert.match(body, /persist\(\);\s*refresh\(\);/);
  assert.match(body, /maybeAiMove\(\);/);
  assert.match(app, /els\.fenText\.value = game\.fen\(\);/);
});

test('文案對齊象棋：新局、執子、難度、記譜、教學勾選', () => {
  assert.match(html, /id="new-game">新局<\/button>/);
  assert.ok(!html.includes('開新局'), '按鈕不應再寫開新局');
  assert.match(html, /執子\s*<select id="player-color-select">\s*<option value="w">執白先行<\/option>\s*<option value="b">執黑後行<\/option>/);
  for (const label of ['1 新手', '2 入門', '3 休閒', '4 進階', '5 高手']) {
    assert.ok(html.includes(`>${label}</option>`), `難度選項應含 ${label}`);
  }
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((level) => LEVELS[level].label),
    ['1 新手', '2 入門', '3 休閒', '4 進階', '5 高手'],
  );
  assert.match(html, /<h2>記譜<\/h2>/);
  assert.ok(!html.includes('走法紀錄') && !css.includes('尚未走棋'));
  assert.match(html, /教學模式（危險提醒＋提示；雙人開局前決定）/);
  assert.ok(!html.includes('settings-note'), '教學註記區已拿掉');
  assert.match(app, /建議步：\$\{pvParts\[0\]/);
  assert.match(app, /後續變化：\$\{pvParts\.slice\(1\)\.join\('、'\)\}/);
  assert.match(css, /\.hint-output \{[^}]*color: #1d5c38;/);
});

test('版面對齊象棋：標題列狀態、單一面板、控制順序、無頁尾副標', () => {
  // 標題左、狀態右同一列；副標拿掉。
  assert.match(html, /<header class="app-header">\s*<h1>KiteChess 西洋棋<\/h1>\s*<p id="status"/);
  assert.ok(!html.includes('雙人同裝置，或跟電腦下棋'), '副標已拿掉');
  assert.ok(!html.includes('<footer>'), '頁尾已拿掉');
  assert.match(html, /<a href="THIRD_PARTY_NOTICES">第三方授權聲明<\/a>/);
  // 單一面板、無卡片標題；吃子資訊列移除。
  assert.ok(!html.includes('對局設定') && !html.includes('class="card"'));
  assert.ok(!html.includes('player-bar') && !css.includes('.player-bar'));
  // 控制順序：模式／執子／難度 → 新局／翻轉／認輸／重試／安裝／教學勾選
  // → 記譜 → 匯入／匯出 → 訊息 → 授權連結。
  const order = [
    'mode-select', 'player-color-select', 'level-select',
    'new-game', 'flip-board', 'resign', 'retry-engine', 'install-app',
    'teaching-enabled', 'move-list', 'fen-text', 'export-fen', 'import-fen',
    'message', 'THIRD_PARTY_NOTICES',
  ].map((id) => html.indexOf(id));
  assert.ok(order.every((pos) => pos >= 0), '控制項都應存在');
  assert.deepEqual(order, [...order].sort((a, b) => a - b), '控制順序應照象棋');
  // flex 並排、棋盤欄 720px、面板 420px、標題 1.4rem、按鈕 44px 圓角 6px。
  assert.match(css, /main\.layout \{\s*display: flex;/);
  assert.match(css, /\.board-panel \{ flex: 1 1 340px; max-width: 720px; \}/);
  assert.match(css, /\.side-panel \{[^}]*max-width: 420px;/s);
  assert.match(css, /\.app-header h1 \{ margin: 0; font-size: 1\.4rem; \}/);
  assert.match(css, /select, button, textarea \{[^}]*min-height: 44px;[^}]*border-radius: 6px;/s);
  assert.match(css, /\.move-list \{[^}]*max-height: 220px;/s);
  // 斷點：手機 ≤720、平板直向 721–1100、橫向高度約束。
  assert.match(css, /@media \(max-width: 720px\)/);
  assert.match(css, /@media \(min-width: 721px\) and \(max-width: 1100px\) and \(orientation: portrait\)/);
  assert.match(css, /@media \(min-width: 721px\) and \(max-height: 900px\) and \(orientation: landscape\) \{[^}]*max-width: calc\(100dvh - 220px\);/s);
  assert.ok(!css.includes('max-width: 860px'), '舊 860 斷點已移除');
});

test('執子／難度雙人模式永遠顯示', () => {
  assert.ok(!app.includes('playerColorRow') && !app.includes('levelRow'));
  assert.ok(!/\.hidden = pending\.mode/.test(app));
});

test('悔棋放寬照象棋：只看有無著法，試走／思考／動畫中都能按', () => {
  assert.match(app, /els\.undo\.disabled = game\.moves\.length === 0;/);
  const undoFn = app.slice(app.indexOf('function undoMove()'));
  const body = undoFn.slice(0, undoFn.indexOf('\n}\n'));
  // 先取消搜尋／試走／動畫再退步。
  assert.match(body, /cancelAiSearch\(\);/);
  assert.match(body, /clearTeach\(\);/);
  assert.match(body, /animating = false;/);
  // 人機退到輪到玩家為止；只剩電腦一步也退，之後重啟電腦。
  assert.match(body, /while \(game\.moves\.length > 0 && game\.turn\(\) !== state\.game\.playerColor\)/);
  assert.match(body, /maybeAiMove\(\);/);
  assert.ok(!body.includes('目前只有電腦走過一步'), '不再擋只剩電腦一步的悔棋');
});
