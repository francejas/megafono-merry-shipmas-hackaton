// Service worker del panel de Alertas MDP: muestra los avisos push y atiende sus acciones.
// Payload (src/push/push.ts): { title, body, url, urgent, reportId? }. Sin datos de vecinos.

const ADMIN_URL = '/admin';

// Solo URLs del mismo origen: nunca abrimos orígenes externos aunque el payload los traiga.
function safeUrl(raw) {
  try {
    const u = new URL(raw || ADMIN_URL, self.location.origin);
    return u.origin === self.location.origin ? u.pathname + u.search + u.hash : ADMIN_URL;
  } catch {
    return ADMIN_URL;
  }
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const urgent = !!data.urgent;
  const reportId = data.reportId;
  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: safeUrl(data.url), reportId },
    requireInteraction: urgent,
  };
  if (reportId) options.tag = 'report-' + reportId;
  if (urgent && reportId) options.actions = [{ action: 'approve', title: 'Aprobar' }];
  event.waitUntil(self.registration.showNotification(data.title || 'Alertas MDP', options));
});

async function openPanel(url) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const open = clients.find((c) => new URL(c.url).origin === self.location.origin && new URL(c.url).pathname.startsWith(ADMIN_URL));
  if (open) {
    await open.focus();
    if ('navigate' in open) return open.navigate(url);
    return undefined;
  }
  return self.clients.openWindow(url);
}

self.addEventListener('notificationclick', (event) => {
  const { url, reportId } = event.notification.data || {};
  event.notification.close();
  const target = safeUrl(url);

  if (event.action === 'approve' && reportId) {
    event.waitUntil(
      (async () => {
        let ok = false;
        try {
          const res = await fetch('/api/admin/reports/' + encodeURIComponent(reportId) + '/approve', {
            method: 'POST',
            credentials: 'same-origin',
          });
          ok = res.ok;
        } catch {
          ok = false;
        }
        if (ok) {
          await self.registration.showNotification('Aprobado', {
            body: 'El reporte quedó aprobado.',
            icon: '/icons/icon-192.png',
            tag: 'report-' + reportId,
          });
        } else {
          await openPanel(target);
        }
      })(),
    );
    return;
  }

  event.waitUntil(openPanel(target));
});
