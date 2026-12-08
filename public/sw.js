// C9 PWA service worker — lightweight app-shell cache.
//
// Update strategy:
// - Every release that changes any shell file MUST bump VERSION below. The byte change in
//   /sw.js makes the browser install the new worker; install precaches the shell into a new
//   cache, activate deletes old caches, skipWaiting + clients.claim hand over immediately.
// - Page navigations (/, /index.html, /room.html, /r/*) are network-first, so an online user
//   always gets the latest HTML; the cached copy is only an offline fallback.
// - Static same-origin GET assets (css/js/vendor/icons/manifest) are network-first too: online
//   users get the deployed file on the very next load (files have no content hash in their
//   names, so cache-first/SWR could serve a stale css/js once). Cache is the offline fallback.
// - SW-originated fetches use cache: "no-store" (always hit the network), so the
//   browser HTTP cache cannot hand the SW a stale copy.
// - Never touched: non-GET requests, cross-origin requests, /api/*, /ws, /ws/* and WebSocket
//   upgrades. Those always go straight to the network.

const VERSION = "c9-1";
const CACHE = `qr-room-shell-${VERSION}`;
const ROOM_SHELL = "/room"; // /room.html 307→/room in Static Assets
const HOME_SHELL = "/";

const PRECACHE = [
  "/",
  "/room",
  "/manifest.webmanifest",
  "/css/app.css",
  "/js/app.js",
  "/js/code.js",
  "/js/copy.js",
  "/js/pwa.js",
  "/js/qr-render.js",
  "/js/room.js",
  "/js/scanner.js",
  "/js/ws.js",
  "/vendor/barcode-detector.mjs",
  "/vendor/qrcode.mjs",
  "/favicon.svg",
  "/favicon-32.png",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-192.png",
  "/icon-maskable-512.png",
];
// Large decoder wasm: cached opportunistically on first use (runtime), not precached.

const STATIC_PREFIXES = ["/css/", "/js/", "/vendor/", "/icons/"];
const STATIC_FILES = new Set([
  "/manifest.webmanifest",
  "/favicon.svg",
  "/favicon-32.png",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-192.png",
  "/icon-maskable-512.png",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // cache: "reload" bypasses the HTTP cache so the new version precaches fresh files.
      await Promise.all(
        PRECACHE.map(async (path) => {
          try {
            const res = await fetch(new Request(path, { cache: "reload", credentials: "same-origin" }));
            if (isCacheable(res)) await cache.put(path, res);
          } catch {
            /* offline during install: runtime caching fills it later */
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k.startsWith("qr-room-shell-") && k !== CACHE).map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

function isCacheable(res) {
  return res && res.ok && res.status === 200 && res.type === "basic" && !res.redirected;
}

function isDynamicPath(path) {
  return path === "/api" || path.startsWith("/api/") || path === "/ws" || path.startsWith("/ws/");
}

function isStaticAsset(path) {
  return STATIC_FILES.has(path) || STATIC_PREFIXES.some((p) => path.startsWith(p));
}

function isRoomNavigation(path) {
  return path === "/room" || path === "/room.html" || path === "/r" || path.startsWith("/r/");
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (req.headers.has("upgrade")) return; // WebSocket handshake
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isDynamicPath(url.pathname)) return;
  if (url.pathname === "/sw.js") return;

  if (req.mode === "navigate") {
    event.respondWith(networkFirstNavigation(req, url));
    return;
  }
  if (isStaticAsset(url.pathname)) {
    event.respondWith(networkFirstStatic(event, req));
  }
});

async function networkFirstNavigation(req, url) {
  const cache = await caches.open(CACHE);
  const fallbackKey = isRoomNavigation(url.pathname) ? ROOM_SHELL : HOME_SHELL;
  try {
    const res = await fetch(new Request(req, { cache: "no-store" }));
    if (isCacheable(res) && (url.pathname === "/" || url.pathname === "/index.html" || isRoomNavigation(url.pathname))) {
      // Store room pages under the shared room shell key (all /r/* serve the same room.html).
      cache.put(fallbackKey, res.clone()).catch(() => {});
    }
    return res;
  } catch {
    const cached = (await cache.match(fallbackKey)) || (await cache.match(HOME_SHELL));
    return cached || Response.error();
  }
}

async function networkFirstStatic(event, req) {
  const cache = await caches.open(CACHE);
  const key = new URL(req.url).pathname; // ignore query string for cache key
  try {
    const res = await fetch(new Request(req, { cache: "no-store" }));
    if (isCacheable(res)) {
      const copy = res.clone();
      event.waitUntil(cache.put(key, copy).catch(() => {}));
    }
    // Non-OK (e.g. 404) is passed through untouched.
    if (res.ok) return res;
    return (await cache.match(key)) || res;
  } catch {
    return (await cache.match(key)) || Response.error();
  }
}
