/* 知微 · 离线外壳 Service Worker（支持根目录与 GitHub Pages 子路径；不缓存 API） */
const CACHE = 'zhiwei-shell-v1.1.0';
const BASE = new URL('./', self.location.href);
const API_PREFIX = new URL('./api/', self.location.href).pathname;
const at = (rel) => new URL(rel, BASE).href;
const CORE_REL = [
  './',
  './index.html',
  './css/app.css',
  './js/icons.js',
  './js/store.js',
  './js/markdown.js',
  './js/client-ai.js',
  './js/app.js',
  './vendor/marked.umd.js',
  './vendor/purify.min.js',
  './vendor/katex/katex.min.js',
  './vendor/katex/katex.min.css',
  './vendor/katex/fonts.json',
  './manifest.webmanifest',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(CORE_REL.map(at));
    try {
      const res = await fetch(at('./vendor/katex/fonts.json'));
      if (res.ok) {
        const names = await res.json();
        if (Array.isArray(names)) {
          const woff2 = names.filter((n) => typeof n === 'string' && n.endsWith('.woff2'));
          await cache.addAll(woff2.map((n) => at('./vendor/katex/fonts/' + n)));
        }
      }
    } catch (e) { /* fonts will be cached lazily */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE && k.startsWith('zhiwei-shell-')).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith(API_PREFIX)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const fresh = await fetch(req);
      if (fresh && fresh.ok) cache.put(req, fresh.clone()).catch(() => {});
      return fresh;
    } catch (e) {
      const cached = await cache.match(req, { ignoreSearch: false });
      if (cached) return cached;
      if (req.mode === 'navigate') {
        const shell = await cache.match(at('./index.html')) || await cache.match(at('./'));
        if (shell) return shell;
      }
      return new Response('离线状态下暂无这个资源', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});
