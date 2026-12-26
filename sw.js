// KiteChess 西洋棋 Service Worker：網路優先、失敗用快取，避免使用者卡在舊版。
// 改版時把 CACHE 版本號 +1，舊快取會在 activate 時清掉。
// skipWaiting + clients.claim：新版 SW 立即接管，不等所有分頁關閉；
// 代價是同一分頁可能短暫混用新舊資源，但網路優先下每次載入都拿最新版，
// 對個人用靜態站是划算的取捨（比照 KiteXiangqi）。
const CACHE = 'kite-chess-v7';
const CORE = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './js/app.js',
  './js/board.js',
  './js/engine.js',
  './js/game.js',
  './js/storage.js',
  './js/teaching.js',
  './js/turn-banner.js',
  './vendor/chess.js',
  './vendor/stockfish-19-lite-single.js',
  './vendor/stockfish-19-lite-single.wasm',
  './assets/pieces/Chess_bdt45.svg',
  './assets/pieces/Chess_blt45.svg',
  './assets/pieces/Chess_kdt45.svg',
  './assets/pieces/Chess_klt45.svg',
  './assets/pieces/Chess_ndt45.svg',
  './assets/pieces/Chess_nlt45.svg',
  './assets/pieces/Chess_pdt45.svg',
  './assets/pieces/Chess_plt45.svg',
  './assets/pieces/Chess_qdt45.svg',
  './assets/pieces/Chess_qlt45.svg',
  './assets/pieces/Chess_rdt45.svg',
  './assets/pieces/Chess_rlt45.svg',
  './THIRD_PARTY_NOTICES',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(CORE)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          void caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const fallback = await caches.match('./index.html');
          if (fallback) return fallback;
        }
        throw new Error('離線且無快取');
      }),
  );
});
