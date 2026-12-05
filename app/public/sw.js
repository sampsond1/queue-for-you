self.addEventListener('push', (event) => {
  let payload = {}
  try { payload = event.data ? event.data.json() : {} } catch { payload = {} }
  const title = typeof payload.title === 'string' ? payload.title : 'Queue for You'
  const body = typeof payload.body === 'string' ? payload.body : 'You have reached the front of the queue.'
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: new URL('favicon.svg', self.registration.scope).href,
    data: { url: payload.url || self.registration.scope },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = new URL(event.notification.data?.url || self.registration.scope)
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    const existing = clients.find((client) => new URL(client.url).origin === target.origin)
    if (existing) return existing.focus()
    return self.clients.openWindow(target.href)
  }))
})
