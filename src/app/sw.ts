/// <reference lib="webworker" />
// The service worker, which shows the alerts that the runner sends. vite.config.ts serves it as
// /sw.js: a worker is in charge of the pages below its own address. It keeps nothing for a page
// that is offline.
import type { Alert } from "../core/contract.ts";

declare const self: ServiceWorkerGlobalScope;

// A new version takes over at once, also on the pages that are open.
self.addEventListener("install", () => void self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  if (!event.data) return;
  const { title, body, url, tag }: Alert = event.data.json();
  // Safari takes the permission back from an app that gets an alert and does not show it.
  event.waitUntil(
    self.registration.showNotification(title, { body, tag, icon: "/icon-192.png", data: url }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data));
});
