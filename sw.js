/* ================================================================
   Sales Tracker Pro — Service Worker
   - Offline-first caching (cache-first for assets, network-first for data)
   - Midnight auto-backup via periodic sync / alarm
   - Background sync for deferred saves
   ================================================================ */

const CACHE_NAME = 'sales-tracker-pro-v3';
const STATIC_ASSETS = [
  './index.html',
  './app.js',
  './styles.css',
  './db.js',
  './manifest.json'
];

// ── Install: pre-cache all static assets ──────────────────────
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(STATIC_ASSETS).catch(err => {
        // Partial failure is OK — cache what we can
        console.warn('[SW] Pre-cache partial failure:', err);
      });
    }).then(() => self.skipWaiting())
  );
});

// ── Activate: clean old caches ────────────────────────────────
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(key => key !== CACHE_NAME)
          .map(key => {
            console.log('[SW] Deleting old cache:', key);
            return caches.delete(key);
          })
      )
    ).then(() => self.clients.claim())
  );
});

// ── Fetch: cache-first for static, passthrough for others ─────
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Only cache same-origin requests
  if (url.origin !== self.location.origin) {
    return; // let external requests (fonts, etc.) pass through
  }

  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;

      return fetch(event.request).then(response => {
        // Cache successful responses
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      }).catch(() => {
        // Offline fallback
        if (event.request.destination === 'document') {
          return caches.match('./index.html');
        }
      });
    })
  );
});

// ── Message handler: receive commands from main thread ────────
self.addEventListener('message', event => {
  const { type, payload } = event.data || {};

  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
  }

  if (type === 'MIDNIGHT_BACKUP') {
    // Triggered by the app when midnight crosses
    broadcastToClients({ type: 'TRIGGER_BACKUP', payload });
  }

  if (type === 'CACHE_UPDATE') {
    // Force re-cache specific assets
    caches.open(CACHE_NAME).then(cache => {
      STATIC_ASSETS.forEach(url => {
        fetch(url + '?v=' + Date.now()).then(res => {
          if (res.ok) cache.put(url, res);
        }).catch(() => {});
      });
    });
  }
});

// ── Broadcast to all open clients ────────────────────────────
function broadcastToClients(msg) {
  self.clients.matchAll({ includeUncontrolled: true, type: 'window' }).then(clients => {
    clients.forEach(client => client.postMessage(msg));
  });
}

// ── Periodic background sync (if supported) ───────────────────
self.addEventListener('periodicsync', event => {
  if (event.tag === 'midnight-backup') {
    event.waitUntil(
      broadcastToClients({ type: 'TRIGGER_BACKUP', source: 'periodicsync' })
    );
  }
});

// ── Push notifications (future use) ──────────────────────────
self.addEventListener('push', event => {
  if (!event.data) return;
  const data = event.data.json();
  self.registration.showNotification(data.title || 'Sales Tracker', {
    body: data.body || '',
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png'
  });
});
