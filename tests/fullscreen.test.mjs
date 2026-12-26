import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const html = read('index.html');
const css = read('css/styles.css');
const app = read('js/app.js');

test('滿版浮動按鈕、面板與回合橫幅存在於 index.html', () => {
  assert.match(html, /id="panel-fab"[^>]*aria-expanded="false"/);
  assert.match(html, /id="panel-fab"[^>]*aria-controls="control-panel"/);
  assert.match(html, /id="panel-fab"[^>]*>☰<\/button>/);
  assert.match(html, /id="control-panel" class="control-panel"/);
  assert.match(html, /id="turn-banner-top" class="turn-banner turn-banner-top"/);
  assert.match(html, /id="turn-banner-bottom" class="turn-banner turn-banner-bottom"/);
  assert.ok(!html.includes('turn-indicator'), '舊回合小標籤 pill 應移除，不要兩套並存');
});

test('控制按鈕不複製：每個既有控制 id 只出現一次', () => {
  for (const id of [
    'mode-select', 'level-select', 'teaching-enabled',
    'new-game', 'flip-board', 'resign', 'show-hint', 'confirm-trial',
    'retry-trial', 'cancel-hint', 'undo', 'move-list', 'status',
  ]) {
    const count = html.split(`id="${id}"`).length - 1;
    assert.equal(count, 1, `#${id} 應只出現一次，實際 ${count} 次`);
  }
});

test('滿版只在粗指標裝置生效，桌面與人機版面不變', () => {
  // 預設（非滿版）三個新元素都不顯示。
  assert.match(css, /\.panel-fab, \.turn-banner, \.control-panel \{ display: none; \}/);
  // 滿版樣式全包在 pointer: coarse 媒體查詢內。
  const coarse = css.slice(css.indexOf('@media (pointer: coarse)'));
  assert.ok(coarse.length > 0, '應有 @media (pointer: coarse)');
  for (const selector of [
    'html.two-player-fullscreen .app-header',
    'html.two-player-fullscreen main.layout',
    'html.two-player-fullscreen #board-root',
    'html.two-player-fullscreen .panel-fab',
    'html.two-player-fullscreen.panel-open .control-panel',
  ]) {
    assert.ok(coarse.includes(selector), `${selector} 應在粗指標媒體查詢內`);
    assert.equal(css.indexOf(selector), css.lastIndexOf(selector), `${selector} 不應在媒體查詢外重複定義`);
  }
  // 棋盤近滿版尺寸：寬高都扣兩倍留白，不貼邊；頁面不捲動。
  assert.match(coarse, /--board-gutter: clamp\(12px, 3vmin, 28px\);/);
  assert.match(coarse, /--board-size: min\(calc\(100vw - var\(--board-gutter\) \* 2\), calc\(100dvh - var\(--board-gutter\) \* 2\)\);/);
  assert.match(coarse, /#board-root \{[^}]*width: var\(--board-size\);/s);
  assert.ok(!/width: min\(100vw, 100dvh\);/.test(coarse), '不應再有貼邊滿版尺寸公式');
  // 留白後棋盤回復圓角（不再 border-radius: 0 貼邊）。
  assert.match(coarse, /\.board-wrap \{[^}]*border-radius: 8px;/s);
  assert.ok(!/\.board-wrap \{ border-radius: 0; \}/.test(coarse), '棋盤不應再貼邊直角');
  // FAB 44px、偏移取留白一半（照象棋）；回合橫幅在留白中央。
  assert.match(coarse, /--fab-right: calc\(env\(safe-area-inset-right, 0px\) \+ var\(--board-gutter\) \/ 2\);/);
  assert.match(coarse, /\.panel-fab \{[^}]*right: var\(--fab-right\);[^}]*bottom: var\(--fab-bottom\);[^}]*width: 44px;[^}]*height: 44px;/s);
  assert.match(coarse, /\.turn-banner-bottom \{[^}]*top: calc\(100dvh - \(100dvh - var\(--board-size\)\) \/ 4\);/s);
  assert.match(coarse, /\.turn-banner-top \{[^}]*rotate\(180deg\)/s);
  // 面板寬 min(92vw, 380px)、右緣對齊留白（照象棋）。
  assert.match(coarse, /\.control-panel \{[^}]*right: var\(--board-gutter\);[^}]*bottom: calc\(var\(--fab-bottom\) \+ 44px \+ 0\.5rem\);/s);
  assert.match(coarse, /\.control-panel \{[^}]*width: min\(92vw, 380px\);/s);
  assert.match(coarse, /html\.two-player-fullscreen body \{[^}]*overflow: hidden;/s);
  // 面板內容過長時內部捲動。
  assert.match(coarse, /\.control-panel \{[^}]*overflow-y: auto;/s);
  // 面板限高約 50dvh，展開時仍看得到一部分棋盤。
  assert.match(coarse, /\.control-panel \{[^}]*max-height: 50dvh;/s);
});

test('留白公式推算：各尺寸棋盤四邊至少留 clamp 留白', () => {
  // 從 CSS 讀 clamp 參數推算，避免測試與樣式各寫一份數字。
  const [, min, vmin, max] = css.match(/--board-gutter: clamp\((\d+)px, ([\d.]+)vmin, (\d+)px\);/).map(Number);
  const gutter = (w, h) => Math.min(max, Math.max(min, (Math.min(w, h) * vmin) / 100));
  const board = (w, h) => Math.min(w - gutter(w, h) * 2, h - gutter(w, h) * 2);
  // 手機直向：3vmin=11.7 夾到下限 12，棋盤 366，左右各 12。
  assert.equal(gutter(390, 844), 12);
  assert.equal(board(390, 844), 366);
  // 平板直向／橫向：3vmin=24，棋盤 752，受約束軸兩邊各 24。
  assert.equal(gutter(800, 1280), 24);
  assert.equal(board(800, 1280), 752);
  assert.equal(gutter(1280, 800), 24);
  assert.equal(board(1280, 800), 752);
  // 大螢幕夾到上限 28，不無限放大留白。
  assert.equal(gutter(1600, 1200), 28);
  // 任一尺寸四邊留白都不小於 gutter（置中，受約束軸恰等於）。
  for (const [w, h] of [[390, 844], [800, 1280], [1280, 800], [844, 390], [768, 1024]]) {
    const side = (w - board(w, h)) / 2;
    const top = (h - board(w, h)) / 2;
    assert.ok(side >= gutter(w, h) - 1e-9 && top >= gutter(w, h) - 1e-9, `${w}x${h} 四邊留白應 >= ${gutter(w, h)}`);
    assert.ok(Math.abs(side - gutter(w, h)) < 1e-9 || Math.abs(top - gutter(w, h)) < 1e-9,
      `${w}x${h} 受約束軸留白應恰為 gutter`);
  }
});

test('升變彈窗 z-index 在浮動面板與 FAB 之上', () => {
  const zOf = (pattern) => Number(css.match(pattern)[1]);
  const fabZ = zOf(/\.panel-fab \{[^}]*z-index: (\d+);/s);
  const panelZ = zOf(/\.panel-open \.control-panel \{[^}]*z-index: (\d+);/s);
  const dialogZ = zOf(/\.dialog-backdrop \{[^}]*z-index: (\d+);/s);
  assert.ok(dialogZ > panelZ && panelZ > fabZ, `dialog ${dialogZ} > panel ${panelZ} > fab ${fabZ}`);
});

test('app.js 以雙人模式＋粗指標切換滿版 class', () => {
  assert.match(app, /window\.matchMedia\('\(pointer: coarse\)'\)/);
  assert.match(app, /state\.game\.mode === 'two' && coarsePointer\.matches/);
  assert.match(app, /classList\.toggle\('two-player-fullscreen', active\)/);
  // refresh() 每次同步：切模式直接開新局、重新整理還原雙人存檔都走這條。
  assert.match(app, /function refresh\(animation = null\) \{\s*syncFullscreenLayout\(\);/);
  assert.match(app, /coarsePointer\.addEventListener\?\.\('change', syncFullscreenLayout\)/);
});

test('面板重用既有 DOM 節點，離開滿版原位還原', () => {
  assert.ok(!app.includes('els.topPlayer') && !app.includes('els.bottomPlayer'),
    '吃子資訊列已移除，panelNodes 不應再含玩家列');
  // 面板順序照象棋：教學列→五格→提示文字→原面板控制。
  const panelList = app.slice(app.indexOf('const panelNodes = ['), app.indexOf('];', app.indexOf('const panelNodes = [')));
  const order = [...panelList.matchAll(/els\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual(order, ['teachingBar', 'quickActions', 'hintOutput', 'sidePanel']);
  assert.match(app, /els\.controlPanel\.append\(\.\.\.panelNodes\)/);
  assert.match(app, /placeholder\.parentNode\.insertBefore\(node, placeholder\)/);
  assert.match(app, /setPanelOpen\(false\)/);
});

test('FAB 切換面板、點面板外收起、面板內操作不自動收起', () => {
  assert.match(app, /els\.panelFab\.addEventListener\('click', \(\) => setPanelOpen\(!panelOpen\)\)/);
  assert.match(app, /els\.controlPanel\.contains\(event\.target\)/);
  assert.match(app, /els\.panelFab\.contains\(event\.target\)/);
  assert.match(app, /classList\.toggle\('panel-open', open\)/);
  assert.match(app, /setAttribute\('aria-expanded', String\(open\)\)/);
});

test('回合橫幅隨 refresh 同步輪到誰', () => {
  assert.match(app, /renderTurnBanner\(status\);/);
  assert.match(app, /turnBannerState\(\{/);
  assert.match(app, /flipped: state\.game\.flipped,/);
});

test('Service Worker 快取版本已升至 v7', () => {
  const sw = read('sw.js');
  assert.match(sw, /const CACHE = 'kite-chess-v7';/);
  for (const path of ['./index.html', './css/styles.css', './js/app.js']) {
    assert.ok(sw.includes(`'${path}'`), `CORE 應含 ${path}`);
  }
});

test('介面無使用者切換與父子字樣，標題為 KiteChess 西洋棋', () => {
  assert.match(html, /<title>KiteChess 西洋棋<\/title>/);
  assert.match(html, /<h1>KiteChess 西洋棋<\/h1>/);
  for (const id of ['profile-switch', 'profile-dad', 'profile-son']) {
    assert.ok(!html.includes(`id="${id}"`), `index.html 不應再有 #${id}`);
  }
  const manifest = read('manifest.json');
  assert.equal(JSON.parse(manifest).name, 'KiteChess 西洋棋');
  assert.equal(JSON.parse(manifest).short_name, '西洋棋');
  // 使用者可見文字（HTML／manifest／app 訊息／CSS／SW）不寫死父子。
  for (const [name, text] of [
    ['index.html', html], ['manifest.json', manifest],
    ['js/app.js', app], ['css/styles.css', css], ['sw.js', read('sw.js')],
  ]) {
    assert.ok(!/爸爸|兒子|父子/.test(text), `${name} 不應出現爸爸／兒子／父子`);
  }
  assert.match(app, /已重置為新局；設定保留。/);
});

test('切換模式直接以新模式開新局，不用按新局', () => {
  // mode change handler：與目前棋局不同就直接 startNewGame({ modeSwitch })，
  // 教學回到新模式預設（人機開、雙人關）。
  assert.match(app, /els\.mode\.addEventListener\('change', \(\) => \{/);
  assert.match(app, /if \(newMode === state\.game\.mode\) \{/);
  assert.match(app, /const started = startNewGame\(\{ modeSwitch: true \}\);/);
  // 同模式按「新局」不帶 modeSwitch，保留手動教學設定。
  assert.match(app, /els\.newGame\.addEventListener\('click', \(\) => startNewGame\(\)\);/);
  assert.match(app, /const teaching = teachingForNewGame\(state, pending\.mode, \{\s*modeSwitch,/);
  // startNewGame 保留未結束棋局 confirm，取消回傳 false，且 confirm 在
  // 任何狀態變更之前，取消時教學與原棋局都不變。
  assert.match(app, /if \(!ok\) return false;/);
  assert.match(app, /maybeAiMove\(\);\s*return true;/);
  // 取消 confirm：下拉、settings 與教學選擇回復目前棋局。
  assert.match(app, /if \(!started\) \{\s*\/\/ Cancelled: revert[^\n]*\n\s*\/\/[^\n]*\n\s*pendingTeaching = previousPendingTeaching;\s*els\.mode\.value = state\.game\.mode;/);
  // FEN 匯入不算切模式：教學沿用目前棋局，鎖定解除（started: false）。
  const importBody = app.slice(app.indexOf('function importFen()'));
  assert.match(importBody, /teaching: state\.game\.teaching,/);
  assert.match(importBody, /started: false,/);
  // 模式與執子都立即生效，不再有 pending 提示。
  assert.ok(!app.includes('需按「開新局」') && !app.includes('需按「新局」才套用'),
    '不應再有 pending 提示');
  // 執子立即生效：換邊、翻盤、輪到電腦就走，不開新局。
  const colorHandler = app.slice(app.indexOf("els.playerColor.addEventListener('change'"));
  const handlerBody = colorHandler.slice(0, colorHandler.indexOf('\n});'));
  assert.ok(!handlerBody.includes('startNewGame'), '執子 change 不應開新局');
  assert.match(handlerBody, /state\.game\.playerColor = newColor;/);
  assert.match(handlerBody, /state\.game\.flipped = newColor === 'b';/);
  assert.match(handlerBody, /maybeAiMove\(\);/);
});
