const CACHE_NAME = "nexatrade-app-v3";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./payments.js",
  "./supabase-config.js",
  "./manifest.webmanifest",
  "./messages.html",
  "./messages.css",
  "./messages.js",
  "./messages.webmanifest",
  "./messages-icon-192.png",
  "./messages-icon-512.png",
  "./nexatrade-icon-192.png",
  "./nexatrade-icon-512.png",
  "./nexatrade-icon-maskable-192.png",
  "./nexatrade-icon-maskable-512.png",
  "./nexatrade-icon-180.png",
  "./nexatrade-icon-32.png",
  "./safaricom-mpesa.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => { })
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && (k.startsWith("nexatrade-app-") || k.startsWith("nexatask-app-"))).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Network-first for fresh app updates; fall back to cache offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => { });
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === "navigate") {
          const fallbackPage = url.pathname.toLowerCase().endsWith("/messages.html") ? "./messages.html" : "./index.html";
          const fallback = await caches.match(fallbackPage);
          if (fallback) return fallback;
        }
        throw new Error("Offline and no cached response");
      })
  );
});
// Display incoming push notifications on the phone.
self.addEventListener("push", (event) => {
  let data = {};

  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    console.error("Could not read push notification:", error);
  }

  const title = data.title || "NexaTrade";
  const options = {
    body: data.body || "You have a new message.",
    icon: "./nexatrade-icon-192.png",
    badge: "./nexatrade-icon-192.png",
    tag: data.tag || "nexatrade-message",
    data: {
      url: data.url || "./messages.html"
    },
    renotify: true
  };

  event.waitUntil(
    self.registration.showNotification(title, options)
  );
});

// Open the Messages app when the notification is tapped.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const targetUrl = new URL(
    event.notification.data?.url || "./messages.html",
    self.location.href
  ).href;

  event.waitUntil(
    self.clients.matchAll({
      type: "window",
      includeUncontrolled: true
    }).then(async (clients) => {
      const messagesClient = clients.find((client) =>
        new URL(client.url).pathname.toLowerCase().endsWith("/messages.html")
      );

      if (messagesClient) {
        const focusedClient = await messagesClient.navigate(targetUrl);
        return focusedClient ? focusedClient.focus() : self.clients.openWindow(targetUrl);
      }

      return self.clients.openWindow(targetUrl);
    })
  );
});