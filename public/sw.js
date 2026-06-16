// ================================================================
//  SERVICE WORKER — BJM Payroll PWA
//  Strategi:
//    Static Assets  → Cache First
//    API GET        → Network First + Cache Fallback
//    API POST/PUT   → Network with Offline Queue
//    HTML routes    → Network with Offline Page Fallback
// ================================================================

const CACHE_NAME   = 'bjm-payroll-v1.0.0';
const OFFLINE_DB   = 'bjm-offline-store';
const OFFLINE_STORE = 'pending-queue';

// Static assets yang di-pre-cache saat install
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/offline.html',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

// ── INSTALL ──────────────────────────────────────────────────
self.addEventListener('install', (event) => {
  console.log('[SW] Installing v1.0.0...');
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
  );
});

// ── ACTIVATE ─────────────────────────────────────────────────
self.addEventListener('activate', (event) => {
  console.log('[SW] Activating...');
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// ── FETCH ────────────────────────────────────────────────────
self.addEventListener('fetch', (event) => {
  const { url, method } = event.request;
  const isApi    = url.includes('/api/');
  const isStatic = ['font', 'image', 'script', 'style']
                     .includes(event.request.destination);

  // POST/PUT → coba kirim, queue jika offline
  if (method !== 'GET') {
    event.respondWith(networkWithOfflineQueue(event.request));
    return;
  }

  if (isApi) {
    event.respondWith(networkFirst(event.request));
  } else if (isStatic) {
    event.respondWith(cacheFirst(event.request));
  } else {
    // HTML navigasi → Network, fallback /offline.html
    event.respondWith(
      fetch(event.request).catch(() =>
        caches.match('/offline.html') || caches.match('/')
      )
    );
  }
});

// ── STRATEGY: Cache First ─────────────────────────────────────
async function cacheFirst(req) {
  const cached = await caches.match(req);
  if (cached) return cached;
  try {
    const fresh = await fetch(req);
    const cache = await caches.open(CACHE_NAME);
    cache.put(req, fresh.clone());
    return fresh;
  } catch {
    return new Response('Offline — Resource tidak tersedia', { status: 503 });
  }
}

// ── STRATEGY: Network First ───────────────────────────────────
async function networkFirst(req) {
  try {
    const fresh = await fetch(req);
    const cache = await caches.open(CACHE_NAME);
    cache.put(req, fresh.clone());
    return fresh;
  } catch {
    const cached = await caches.match(req);
    return cached || new Response(
      JSON.stringify({ error: 'Offline', message: 'Data tidak tersedia saat offline' }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

// ── STRATEGY: Network + Offline Queue ────────────────────────
async function networkWithOfflineQueue(req) {
  try {
    return await fetch(req.clone());
  } catch {
    // Offline: simpan ke IndexedDB untuk dikirim nanti
    let payload = {};
    try { payload = await req.clone().json(); } catch {}

    await enqueue({
      uuid:      crypto.randomUUID(),
      url:       req.url,
      method:    req.method,
      headers:   Object.fromEntries(req.headers.entries()),
      payload,
      timestamp: new Date().toISOString(),
    });

    // Register background sync
    self.registration.sync.register('sync-timesheets').catch(() => {});

    return new Response(JSON.stringify({
      success:  true,
      offline:  true,
      message:  'Data tersimpan lokal. Akan dikirim saat koneksi pulih.',
    }), {
      status:  202,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// ── BACKGROUND SYNC ──────────────────────────────────────────
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-timesheets') {
    console.log('[SW] Background sync: timesheets');
    event.waitUntil(flushQueue());
  }
});

async function flushQueue() {
  const items = await getAllQueued();
  let synced = 0;

  for (const item of items) {
    try {
      const res = await fetch(item.url, {
        method:  item.method,
        headers: { 'Content-Type': 'application/json', ...item.headers },
        body:    JSON.stringify(item.payload),
      });
      if (res.ok) {
        await dequeue(item.id);
        synced++;
      }
    } catch {
      // retry berikutnya
    }
  }

  if (synced > 0) {
    // Notify semua tab yang terbuka
    const clients = await self.clients.matchAll({ type: 'window' });
    clients.forEach(c => c.postMessage({
      type:    'SYNC_COMPLETE',
      synced,
      message: `${synced} data absensi berhasil disinkronisasi.`,
    }));
  }
}

// ── IndexedDB Helpers ─────────────────────────────────────────
function openDB() {
  return new Promise((res, rej) => {
    const req = indexedDB.open(OFFLINE_DB, 1);
    req.onupgradeneeded = e => {
      e.target.result.createObjectStore(OFFLINE_STORE, {
        keyPath: 'id', autoIncrement: true,
      });
    };
    req.onsuccess = e => res(e.target.result);
    req.onerror   = rej;
  });
}

async function enqueue(data) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(OFFLINE_STORE, 'readwrite');
    tx.objectStore(OFFLINE_STORE).add(data);
    tx.oncomplete = res;
    tx.onerror    = rej;
  });
}

async function getAllQueued() {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx  = db.transaction(OFFLINE_STORE, 'readonly');
    const req = tx.objectStore(OFFLINE_STORE).getAll();
    req.onsuccess = e => res(e.result);
    req.onerror   = rej;
  });
}

async function dequeue(id) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(OFFLINE_STORE, 'readwrite');
    tx.objectStore(OFFLINE_STORE).delete(id);
    tx.oncomplete = res;
    tx.onerror    = rej;
  });
}

// ── PUSH NOTIFICATION (opsional, untuk alert compliance) ──────
self.addEventListener('push', (event) => {
  if (!event.data) return;
  const data = event.data.json();
  self.registration.showNotification(data.title || 'BJM Payroll', {
    body:    data.body   || '',
    icon:    '/icons/icon-192.png',
    badge:   '/icons/badge-72.png',
    tag:     data.tag    || 'bjm-notif',
    data:    data.url    || '/',
  });
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data || '/'));
});
