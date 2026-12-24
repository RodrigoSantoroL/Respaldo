'use strict';
/* Respaldo iOS: guarda la app entera en el móvil para que funcione sin internet. */
const VERSION = 'respaldo-ios-1.1.2';
const FILES = [
  './',
  "app.js",
  "badge.png",
  "box.png",
  "calles.js",
  "det.onnx",
  "f1.png",
  "i18n.js",
  "icon-180.png",
  "icon-192.png",
  "icon-512.png",
  "index.html",
  "inter.woff2",
  "ios.js",
  "keys.txt",
  "logo.png",
  "manifest.webmanifest",
  "ocr-worker.js",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
  "ort.wasm.min.js",
  "rec.onnx",
  "tema.js",
  "zxing.js",
  "zxing_reader.wasm",
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.registration.active ? null : self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });
/* 1.0.1: aísla la página (COOP/COEP) para que el lector pueda usar varios núcleos del móvil */
const coi = res => {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'require-corp'); h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
};
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async c => coi(await (async () => {
    const hit = await c.match(r, { ignoreSearch: true }) || (r.mode === 'navigate' ? await c.match('./') : null);
    if (hit) return hit;
    const res = await fetch(r);
    if (res.ok && res.type === 'basic') c.put(r, res.clone());
    return res;
  })())));
});
