// L'app si è spostata su https://cashflow-app-1gp.pages.dev: questo service worker sostituisce quello vecchio,
// cancella la copia locale dell'app e si toglie da solo, così dalla prossima apertura arriva la pagina di rimando.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: "window" })) c.navigate(c.url);
})()));
