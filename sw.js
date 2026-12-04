/**
 * Langgeng SmartPOS - Progressive Web App (PWA) Service Worker
 * Menyediakan caching aset offline, waktu muat super cepat, dan instalasi native di Windows, Mac, Android, dan iOS.
 */

const CACHE_NAME = "langgeng-smartpos-v32";

const STATIC_ASSETS = [
  "./",
  "./index.html",
  "./dashboard.html",
  "./product.html",
  "./riwayat.html",
  "./purchase.html",
  "./expense.html",
  "./expense-approval.js",
  "./retur.html",
  "./akuntansi.html",
  "./akuntansi-fase1.js",
  "./akuntansi-fase2.js",
  "./akuntansi-fase3.js",
  "./absensi.html",
  "./report.html",
  "./report-movement.js",
  "./opname.html",
  "./online-users.html",
  "./logo.svg",
  "./manifest.json",
  "./env.js",
  "./theme.css",
  "./theme.js",
  "./shortcuts.js",
  "./mobile-nav.js",
  "./spa-router.js",
  "./vendor/tailwindcss.js",
  "./vendor/alpine.min.js",
  "./vendor/sweetalert2.all.min.js",
  "./vendor/chart.umd.min.js",
];

// 1. Install Event: Cache Aset Inti Aplikasi
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log("[SmartPOS SW] Pre-caching aset aplikasi offline...");
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn(
          "[SmartPOS SW] Sebagian aset gagal di-cache saat install:",
          err,
        );
      });
    }),
  );
});

// 2. Activate Event: Bersihkan Cache Versi Lama
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        return Promise.all(
          keys.map((key) => {
            if (key !== CACHE_NAME) {
              console.log("[SmartPOS SW] Menghapus cache versi lama:", key);
              return caches.delete(key);
            }
          }),
        );
      })
      .then(() => self.clients.claim()),
  );
});

// 3. Fetch Event:
//    - Cross-origin (CDN FontAwesome, Google Fonts, Railway API/MinIO, dll.) TIDAK di-intercept SW
//      agar selalu mengikuti CSP & SRI native browser dan tidak pernah terkena blokir connect-src SW.
//    - Navigasi HTML, CSS & JS aplikasi: Network-First dengan fallback cache (cegah mismatch pasca deploy).
//    - Aset statis lokal (vendor/, logo.svg, manifest.json): Stale-While-Revalidate.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Wajib lewati non-GET, cross-origin (CDN/API/Storage), endpoint API/SSE, dan skema non-HTTP(S)
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.pathname.startsWith("/api/") ||
    url.pathname.includes("/stream/") ||
    url.pathname.endsWith("/sw.js")
  ) {
    return;
  }

  const isAppDocumentOrScript =
    request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname.endsWith(".html") ||
    url.pathname.endsWith(".css") ||
    (url.pathname.endsWith(".js") && !url.pathname.includes("/vendor/"));

  if (isAppDocumentOrScript) {
    // Network-First: selalu ambil versi terbaru dari server, fallback ke cache saat offline
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (
            networkResponse &&
            networkResponse.ok &&
            networkResponse.type === "basic"
          ) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return networkResponse;
        })
        .catch(() =>
          caches.match(request).then((cachedResponse) => {
            if (cachedResponse) return cachedResponse;
            return new Response("Offline - halaman belum tersedia di cache.", {
              status: 503,
              statusText: "Service Unavailable",
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            });
          }),
        ),
    );
    return;
  }

  // Untuk aset statis lokal (vendor/, gambar lokal, manifest): Stale-While-Revalidate
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.match(request).then((cachedResponse) => {
        const fetchPromise = fetch(request)
          .then((networkResponse) => {
            if (
              networkResponse &&
              networkResponse.ok &&
              networkResponse.type === "basic"
            ) {
              cache.put(request, networkResponse.clone());
            }
            return networkResponse;
          })
          .catch(() => {
            if (cachedResponse) return cachedResponse;
            return new Response("", {
              status: 503,
              statusText: "Service Unavailable",
            });
          });

        return cachedResponse || fetchPromise;
      });
    }),
  );
});
