// Only the built-in offline document enters Cache Storage. Network responses
// (including redirects to a sign-in page) are never written there.
const cacheName = "flow-atelier-offline";
const offlinePage = "/offline.html";
const shell = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Flow Atelier · Offline</title>
<style>:root{color-scheme:light dark}body{background:#f1f4f1;color:#16211c;font:1.05rem/1.5 system-ui;margin:12vh auto;padding:1.5rem;max-width:32rem}h1{font:600 1.75rem system-ui}a{color:#1d4d3f}@media(prefers-color-scheme:dark){body{background:#0f1412;color:#e6ece8}a{color:#8ccdb0}}</style>
</head><body><main><h1>Flow Atelier is offline</h1><p>The computer does not answer. It may sleep, or Atelier does not run there. This page goes on by itself once it answers.</p>
<a href="">Try again</a></main>
<script>setInterval(() => fetch(location.href, { cache: "no-store" }).then((r) => r.ok && location.reload(), () => {}), 4000)</script></body></html>`;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.put(offlinePage,
    new Response(shell, { headers: { "Content-Type": "text/html; charset=utf-8" } }))));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || request.mode !== "navigate" ||
      url.origin !== self.location.origin || url.search || request.headers.has("Authorization")) return;
  if (!/^\/(?:dashboard|work(?:\/open|\/flow\/[\w:.-]+)?|launch|designer|kanban|runs\/[\w.-]+|notice\/[a-f0-9]{32})?$/.test(url.pathname)) return;
  event.respondWith(fetch(request).catch(async () => (await caches.open(cacheName)).match(offlinePage)));
});

const says = { blocked: "Needs you", done: "Done", failed: "Failed" };

self.addEventListener("push", (event) => {
  if (!event.data) return;
  const { run_id, status, flow, title, state, line } = event.data.json();
  if (/^[\w:.-]{1,200}$/.test(flow ?? "") && says[state]) {
    event.waitUntil(self.registration.showNotification(String(title), {
      body: [says[state], line].filter(Boolean).join(": "),
      icon: "/pwa/icon-192.png", tag: flow, renotify: true, data: { flow },
    }));
    return;
  }
  if (!/^[a-f0-9]{32}$/.test(run_id) || !["completed", "failed", "stopped"].includes(status)) return;
  event.waitUntil(self.registration.showNotification("Run " + status, {
    icon: "/pwa/icon-192.png", tag: run_id, data: { run_id },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { run_id: token, flow } = event.notification.data ?? {};
  if (!flow && !/^[a-f0-9]{32}$/.test(token)) return;
  const path = flow ? "/work/flow/" + encodeURIComponent(flow) : "/notice/" + token;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      const url = new URL(client.url);
      if (url.origin !== self.location.origin) continue;
      if (flow && url.pathname.startsWith("/work")) {
        // The page is there already, so it only has to change what it shows.
        client.postMessage({ open: path });
        return client.focus();
      }
      try {
        const target = url.pathname === path ? client : await client.navigate(path);
        if (target) return await target.focus();
      } catch { /* The client may have closed since matchAll. */ }
    }
    return self.clients.openWindow(path);
  })());
});

