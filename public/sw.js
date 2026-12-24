/* Wyvern Money service worker.
 * - Financial pages and data are NEVER cached (privacy + freshness): navigations are network-only
 *   with an offline fallback page.
 * - Immutable build assets (/_next/static) and icons are cache-first.
 * - Web Push: shows notifications, tells open tabs to refresh the bell, focuses/opens the deep link on
 *   click, and re-registers itself when the browser rotates the subscription.
 * - Registered as /sw.js?dev=1 by the dev server's push settings: no asset caching there (dev chunks
 *   change content under stable names).
 */
const VERSION = "wyvern-v5"; // bump when cached assets change under the same name (v5: the offline page without a script)
const DEV = new URL(self.location.href).searchParams.get("dev") === "1";
const STATIC_CACHE = `${VERSION}-static`;
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isStaticAsset(url) {
  return url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/");
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(() => caches.match(OFFLINE_URL).then((hit) => hit || Response.error())),
    );
    return;
  }

  if (isStaticAsset(url) && !DEV) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(STATIC_CACHE).then((cache) => cache.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "Wyvern Money", body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || "Wyvern Money";
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body: payload.body || "",
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        tag: payload.tag || undefined,
        data: { url: payload.url || "/overview" },
      }),
      // Open tabs refresh their notification bell right away.
      self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((clients) => clients.forEach((c) => c.postMessage({ type: "dm:notification", id: payload.id || null }))),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/overview", self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clients) => {
      const client = clients.find((c) => "focus" in c);
      if (!client) return self.clients.openWindow(target.href);
      // navigate() rejects for a tab this worker doesn't control yet: open the link instead.
      const focused = await client.focus().catch(() => client);
      try {
        await focused.navigate(target.href);
      } catch {
        await self.clients.openWindow(target.href);
      }
    }),
  );
});

// The push service rotated or expired the subscription: subscribe again with the same key and tell
// the server (cookie-authenticated, same origin) so alerts keep arriving.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription;
      const key = old && old.options ? old.options.applicationServerKey : null;
      const sub =
        event.newSubscription ||
        (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null);
      if (!sub) return;
      await fetch("/api/push/resubscribe", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ oldEndpoint: old ? old.endpoint : null, subscription: sub.toJSON() }),
      });
    })().catch(() => {}),
  );
});
