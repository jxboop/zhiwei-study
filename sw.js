/* 知微 · 离线外壳 Service Worker（支持根目录与 GitHub Pages 子路径；不缓存 API） */
const CACHE = 'zhiwei-shell-v1.2.14';
const BASE = new URL('./', self.location.href);
const API_PREFIX = new URL('./api/', self.location.href).pathname;
const at = (rel) => new URL(rel, BASE).href;
const CORE_REL = [
  './',
  './index.html',
  './css/app.css',
  './js/icons.js',
  './js/learning/memory.js',
  './js/store.js',
  './js/markdown.js',
  './js/client-ai.js',
  './js/context.js',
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
    // 逐个拉取并绕过 HTTP 缓存：任何一个旧字体失败都不能让新版本安装失败
    await Promise.allSettled(CORE_REL.map(async (rel) => {
      const url = at(rel);
      const res = await fetch(url, { cache: 'reload' });
      if (!res || !res.ok) throw new Error('cache fetch failed: ' + rel);
      await cache.put(url, res);
    }));
    try {
      const res = await fetch(at('./vendor/katex/fonts.json'), { cache: 'reload' });
      if (res.ok) {
        const names = await res.json();
        if (Array.isArray(names)) {
          const woff2 = names.filter((n) => typeof n === 'string' && n.endsWith('.woff2'));
          await Promise.allSettled(woff2.map(async (n) => {
            const url = at('./vendor/katex/fonts/' + n);
            const r = await fetch(url, { cache: 'reload' });
            if (r && r.ok) await cache.put(url, r);
          }));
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
      // 静态资源 URL 带 ?v=版本参数时，离线仍命中不带参数的缓存条目
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;
      if (req.mode === 'navigate') {
        const shell = await cache.match(at('./index.html')) || await cache.match(at('./'));
        if (shell) return shell;
      }
      return new Response('离线状态下暂无这个资源', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});
