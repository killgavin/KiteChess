import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

function pngSize(path) {
  const buf = readFileSync(new URL(path, root));
  assert.equal(buf.subarray(1, 4).toString(), 'PNG', `${path} 應為 PNG`);
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

test('manifest 合法且欄位齊全', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.name, 'KiteChess 西洋棋');
  assert.equal(manifest.short_name, '西洋棋');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
  const purposes = manifest.icons.map((icon) => icon.purpose);
  assert.ok(purposes.includes('any') && purposes.includes('maskable'));
  for (const icon of manifest.icons) {
    const [w, h] = pngSize(icon.src.replace('./', ''));
    assert.equal(`${w}x${h}`, icon.sizes, `${icon.src} 尺寸應與 manifest 一致`);
  }
});

test('圖示尺寸正確', () => {
  assert.deepEqual(pngSize('icons/icon-192.png'), [192, 192]);
  assert.deepEqual(pngSize('icons/icon-512.png'), [512, 512]);
  assert.deepEqual(pngSize('icons/icon-maskable-512.png'), [512, 512]);
  assert.deepEqual(pngSize('icons/apple-touch-icon.png'), [180, 180]);
});

test('Service Worker 快取清單涵蓋網站檔案且都存在', () => {
  const sw = read('sw.js');
  const core = [...sw.matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]);
  for (const required of [
    'index.html', 'manifest.json', 'css/styles.css',
    'js/app.js', 'js/teaching.js',
    'vendor/chess.js', 'vendor/stockfish-19-lite-single.wasm',
    'icons/icon-192.png', 'icons/icon-maskable-512.png',
  ]) {
    assert.ok(core.includes(required), `CORE 應含 ${required}`);
  }
  assert.ok(!core.some((path) => path.startsWith('tests/')), 'CORE 不應含 tests');
  for (const path of core) {
    assert.ok(existsSync(new URL(path, root)), `CORE 檔案應存在：${path}`);
  }
  assert.match(sw, /skipWaiting/);
  assert.match(sw, /clients\.claim/);
});

test('index.html 與 app.js 接上 PWA', () => {
  const html = read('index.html');
  assert.match(html, /rel="manifest"/);
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /name="theme-color"/);
  assert.match(html, /id="install-app"[^>]*hidden/);
  const app = read('js/app.js');
  assert.match(app, /serviceWorker\.register\('\.\/sw\.js'\)/);
  assert.match(app, /beforeinstallprompt/);
  assert.match(app, /appinstalled/);
});
