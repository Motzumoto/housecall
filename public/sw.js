// Shows notifications while Housecall is closed, and opens the right chat when one is tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let m = {}; try { m = e.data.json(); } catch { /* a push with no text still has to show something */ }
  e.waitUntil(Promise.all([
    self.registration.showNotification(m.title || 'Housecall', { body: m.body || '', icon: '/icon-180.png', data: { id: m.id }, ...(m.id && { tag: m.id, renotify: true }) }),
    m.badge === undefined ? null : self.navigator.setAppBadge?.(m.badge)?.catch(() => {}),
  ]));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const id = e.notification.data?.id || '';
  e.waitUntil((async () => {
    const [page] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!page) return self.clients.openWindow(`/#${id}`);
    await page.focus(); if (id) page.postMessage({ go: id });
  })());
});
