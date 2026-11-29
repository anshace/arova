/**
 * Spec 56 — the push service worker. Deliberately NO fetch handler: this app must never serve a
 * cached build (the 2026-10 kill switch exists precisely because one did). The worker exists only
 * to receive pushes and open the board on click, and registers only when the server has VAPID keys.
 */
self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: "Arova", body: event.data ? event.data.text() : "" }; }
  event.waitUntil(self.registration.showNotification(data.title || "Arova", {
    body: data.body || "",
    icon: "/icon.svg",
    badge: "/icon.svg",
    data: { url: data.url || "/" },
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data?.url || "/"));
});
