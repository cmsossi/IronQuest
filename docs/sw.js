// Keeps a copy of every file so the app opens without a connection. tools/stamp.py sets VERSION from the files' contents.
// A new version downloads completely, then replaces the old one. A page that is already open has all its code loaded, so it isn't disturbed.
const VERSION = "a10e301d72", CACHE = "ironquest-" + VERSION;
const FILES = ["./", "index.html", "style.css", "app.js", "store.js", "backup.js", "engine.js", "content.js", "sprites.js", "pixel.ttf", "icon-180.png", "icon-512.png", "manifest.webmanifest"];

addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => skipWaiting())));
addEventListener("activate", (e) => e.waitUntil(caches.keys().then((l) => Promise.all(l.filter((k) => k.startsWith("ironquest-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => clients.claim())));
addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || !e.request.url.startsWith(registration.scope)) return;
  e.respondWith(caches.match(e.request, { cacheName: CACHE, ignoreSearch: true }).then((r) => r ?? fetch(e.request)));
});
