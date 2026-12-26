import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { turnBannerState } from '../js/turn-banner.js';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const html = read('index.html');
const css = read('css/styles.css');
const app = read('js/app.js');
const coarse = css.slice(css.indexOf('@media (pointer: coarse)'));

test('橫幅文案：輪到的一方醒目、等待方淡化', () => {
  const white = turnBannerState({ turn: 'w', flipped: false });
  assert.deepEqual(white.bottom, { color: 'w', text: '輪到白方', active: true, check: false });
  assert.deepEqual(white.top, { color: 'b', text: '輪到黑方', active: false, check: false });
  assert.equal(white.tone, 'white');

  const black = turnBannerState({ turn: 'b', flipped: false });
  assert.equal(black.top.active, true);
  assert.equal(black.bottom.active, false);
  assert.equal(black.tone, 'black');
});

test('上下方顏色跟隨棋盤翻轉方向', () => {
  // 翻轉後黑方在下、白方在上，橫幅對應跟著換。
  const flipped = turnBannerState({ turn: 'w', flipped: true });
  assert.equal(flipped.bottom.color, 'b');
  assert.equal(flipped.top.color, 'w');
  assert.equal(flipped.top.active, true);
  assert.equal(flipped.top.text, '輪到白方');
  assert.equal(flipped.bottom.active, false);
});

test('被將軍：該方文案升級，等待方不受影響', () => {
  const state = turnBannerState({ turn: 'b', inCheck: true, flipped: false });
  assert.deepEqual(state.top, { color: 'b', text: '黑方被將軍', active: true, check: true });
  assert.equal(state.bottom.check, false);
  assert.equal(state.bottom.text, '輪到白方');
});

test('終局：勝方那側醒目顯示結果，另一側淡化；和棋兩側都顯示', () => {
  const win = turnBannerState({ turn: 'b', over: true, winner: 'w', flipped: false });
  assert.deepEqual(win.bottom, { color: 'w', text: '白方勝', active: true, check: false });
  assert.equal(win.top.active, false);
  assert.equal(win.tone, 'white');

  const draw = turnBannerState({ turn: 'w', over: true, winner: null, flipped: true });
  assert.equal(draw.top.text, '和棋');
  assert.equal(draw.bottom.text, '和棋');
  assert.equal(draw.tone, 'draw');
});

test('直向 CSS：上下留白中央、上方旋轉 180 度、字級與將軍紅底', () => {
  assert.match(coarse, /\.turn-banner \{[^}]*position: fixed;[^}]*pointer-events: none;/s);
  assert.match(coarse, /\.turn-banner-bottom \{[^}]*transform: translate\(-50%, -50%\);/s);
  assert.match(coarse, /\.turn-banner-top \{[^}]*transform: translate\(-50%, -50%\) rotate\(180deg\);/s);
  assert.match(coarse, /\.turn-banner\.turn-active \{[^}]*font-size: 36px;[^}]*font-weight: 800;/s);
  assert.match(coarse, /\.turn-banner\.turn-waiting \{[^}]*font-size: 26px;[^}]*color: #96918c;/s);
  assert.match(coarse, /\.turn-banner\.turn-active\.turn-black \{ color: #1e1e1e; \}/);
  assert.match(coarse, /\.turn-banner\.turn-white \.turn-dot \{[^}]*background: #fff;[^}]*border: 2px solid/s);
  assert.match(coarse, /\.turn-banner\.turn-check \{[^}]*background: #b3261e;[^}]*color: #fff;/s);
  // 底色跟回合微變。
  assert.match(coarse, /\[data-turn-tone="white"\] body \{ background: #faf3e8; \}/);
  assert.match(coarse, /\[data-turn-tone="black"\] body \{ background: #eeeef0; \}/);
});

test('橫向 CSS：左右色塊、右下左上、字級放大、明暗互換', () => {
  const landscape = coarse.slice(coarse.indexOf('@media (orientation: landscape)'));
  assert.ok(landscape.length > 0, '應有橫向媒體查詢');
  assert.match(landscape, /\.turn-banner-bottom \{[^}]*right: calc\(var\(--board-gutter\) \* 0\.75\);[^}]*transform: translateY\(-50%\);/s);
  assert.match(landscape, /\.turn-banner-top \{[^}]*left: calc\(var\(--board-gutter\) \* 0\.75\);[^}]*transform: translateY\(-50%\) rotate\(180deg\);/s);
  assert.match(landscape, /\.turn-banner\.turn-active \{ font-size: 40px; \}/);
  assert.match(landscape, /\.turn-banner\.turn-waiting \{ font-size: 30px; \}/);
  assert.match(landscape, /\.turn-banner\.turn-active\.turn-white \{ background: #f3e2cf; \}/);
  assert.match(landscape, /\.turn-banner\.turn-active\.turn-black \{ background: #d9d9de; \}/);
  assert.match(landscape, /\.turn-banner\.turn-check \{[^}]*background: #b3261e;/s);
});

test('減少動態關閉底色與橫幅過渡；橫幅層級在面板與彈窗之下', () => {
  assert.match(coarse, /@media \(prefers-reduced-motion: reduce\) \{[^}]*\.turn-banner \{ transition: none; \}/s);
  const bannerZ = Number(coarse.match(/\.turn-banner \{[^}]*z-index: (\d+);/s)[1]);
  const fabZ = Number(coarse.match(/\.panel-fab \{[^}]*z-index: (\d+);/s)[1]);
  const panelZ = Number(coarse.match(/\.panel-open \.control-panel \{[^}]*z-index: (\d+);/s)[1]);
  const dialogZ = Number(css.match(/\.dialog-backdrop \{[^}]*z-index: (\d+);/s)[1]);
  assert.ok(dialogZ > panelZ && panelZ > fabZ && fabZ > bannerZ,
    `dialog ${dialogZ} > panel ${panelZ} > fab ${fabZ} > banner ${bannerZ}`);
});

test('app.js 橫幅渲染：試走中維持回合顯示，舊 pill 不存在', () => {
  assert.match(app, /import \{ turnBannerState \} from '\.\/turn-banner\.js';/);
  assert.match(app, /function renderTurnBanner\(status\) \{/);
  assert.match(app, /document\.documentElement\.dataset\.turnTone = banner\.tone;/);
  assert.ok(!app.includes('turnIndicator'), 'app.js 不應再有舊 pill 參照');
  assert.ok(!html.includes('turn-indicator') && !css.includes('turn-indicator'),
    '舊回合小標籤 pill 應完全移除');
  // 橫幅 DOM：上下各一，含圓點與文字，上方 aria-hidden 防重複朗讀。
  assert.match(html, /id="turn-banner-top"[^>]*aria-hidden="true"/);
  assert.match(html, /id="turn-banner-bottom"[^>]*aria-live="polite"/);
  assert.equal(html.split('class="turn-dot"').length - 1, 2);
  assert.equal(html.split('class="turn-text"').length - 1, 2);
  // SW 快取 v7 且核心清單含新模組。
  const sw = read('sw.js');
  assert.match(sw, /const CACHE = 'kite-chess-v7';/);
  assert.ok(sw.includes("'./js/turn-banner.js'"), 'CORE 應含 turn-banner.js');
});
