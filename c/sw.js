/* Service Worker der Handy-Fassung (Trainings-Cockpit).
   Online liegt alles nur verschluesselt: Code als <pfad>.enc (AES-256-GCM) neben dieser Datei, Daten im geheimen Gist
   (Adresse nur verschluesselt in schluessel.json). Der Schluessel wird auf der Passwort-Seite aus deinem Passwort
   abgeleitet und nur auf diesem Geraet gespeichert (IndexedDB). Ohne Schluessel: Passwort-Seite. */
const BASIS = new URL('./', self.location).pathname
const OFFEN = ['index.html', 'sw.js', 'schluessel.json', 'manifest.webmanifest', 'icon.png', 'icon-192.png', 'version.txt']
const TYP = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', webmanifest: 'application/manifest+json' }
let K = null, GIST = undefined, KGIST = null
const KSPEICHER = 'cockpit-kurven', KMAX = 120

function db() { return new Promise((ok, nein) => { const r = indexedDB.open('cockpit', 1); r.onupgradeneeded = () => r.result.createObjectStore('k'); r.onsuccess = () => ok(r.result); r.onerror = () => nein(r.error) }) }
async function lies(n) { const d = await db(); return new Promise((ok) => { const q = d.transaction('k').objectStore('k').get(n); q.onsuccess = () => ok(q.result); q.onerror = () => ok(null) }) }
async function schluessel() {
  if (K) return K
  const raw = await lies('schluessel'); if (!raw) return null
  K = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']); GIST = (await lies('gist')) || null; return K
}
async function vergiss() { K = null; GIST = undefined; KGIST = null; await caches.delete(KSPEICHER); const d = await db(); const t = d.transaction('k', 'readwrite'); t.objectStore('k').delete('schluessel'); t.objectStore('k').delete('gist') }
const entschl = (k, b) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, k, b.slice(12))
const entpacke = async (buf) => new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
const b64 = (s) => Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0))

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('message', (e) => { if (e.data === 'neu') { K = null; GIST = undefined; KGIST = null } })

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url)
  if (u.origin !== location.origin || !u.pathname.startsWith(BASIS) || e.request.method !== 'GET') return
  const rest = u.pathname.slice(BASIS.length)
  if (rest.endsWith('.enc') || (rest && OFFEN.includes(rest))) return
  e.respondWith(liefern(rest, e.request))
})

const passwortSeite = () => fetch(BASIS + 'index.html', { cache: 'no-cache' })
const gesperrt = (req) => (req.mode === 'navigate' ? passwortSeite() : new Response('gesperrt', { status: 401 }))

const fehlt = () => new Response('{"stufe":"keine"}', { headers: { 'content-type': TYP.json, 'cache-control': 'no-store' } })
/** Eine Einheit (23.12.2026): kurve/<id>.json?h=<kennung>. Verschluesselt im zweiten Gist; bleibt verschluesselt im Speicher des Geraets,
    weil sie sich zur selben Kennung nie aendert – auch ohne Netz und beim zweiten Oeffnen sofort da. */
async function kurve(k, id, h) {
  const c = await caches.open(KSPEICHER), key = BASIS + 'kurve/' + id + '?h=' + h
  let r = h ? await c.match(key) : null
  if (!r) {
    if (!KGIST) { const s = await (await fetch(BASIS + 'schluessel.json', { cache: 'no-cache' })).json(); if (!s.k) return fehlt(); KGIST = new TextDecoder().decode(await entschl(k, b64(s.k))) }
    r = await fetch(KGIST + id + '.enc' + (h ? '?h=' + h : ''), { cache: 'no-cache' }); if (!r.ok) return fehlt()
    if (h) { await c.put(key, r.clone()); const L = await c.keys(); for (const x of L) if (x.url.includes('/kurve/' + id + '?') && !x.url.endsWith(key)) await c.delete(x)
      for (const x of (await c.keys()).slice(0, Math.max(0, L.length - KMAX))) await c.delete(x) }
  }
  return new Response(await entpacke(await entschl(k, b64(await r.text()))), { headers: { 'content-type': TYP.json, 'cache-control': 'no-store' } })
}

async function liefern(rest, req) {
  const k = await schluessel(); if (!k) return gesperrt(req)
  try {
    if (rest === 'daten.json') {          // Daten: gzip + AES-GCM, aus dem Gist (bzw. daneben liegend, falls kein Gist)
      const b = GIST ? b64(await (await fetch(GIST + 'cockpit.enc?t=' + Date.now(), { cache: 'no-store' })).text())
                     : new Uint8Array(await (await fetch(BASIS + 'daten.json.enc', { cache: 'no-store' })).arrayBuffer())
      return new Response(await entpacke(await entschl(k, b)), { headers: { 'content-type': TYP.json, 'cache-control': 'no-store' } })
    }
    const km = rest.match(/^kurve\/(\d{6,20})\.json$/)
    if (km) { try { return await kurve(k, km[1], (new URL(req.url).searchParams.get('h') || '').replace(/[^0-9a-f]/g, '')) } catch { return fehlt() } }   // nie abmelden, nur weil eine Kurve fehlt
    if (rest === 'details.json') {        // Detail-Kurven: wie die Daten gzip + AES-GCM, eigene Datei im Gist – erst in der Detailansicht geholt
      const r = GIST ? await fetch(GIST + 'details.enc?t=' + Date.now(), { cache: 'no-store' }) : await fetch(BASIS + 'details.json.enc', { cache: 'no-store' })
      if (!r.ok) return new Response('{}', { headers: { 'content-type': TYP.json, 'cache-control': 'no-store' } })
      const b = GIST ? b64(await r.text()) : new Uint8Array(await r.arrayBuffer())
      return new Response(await entpacke(await entschl(k, b)), { headers: { 'content-type': TYP.json, 'cache-control': 'no-store' } })
    }
    let p = rest === '' || rest.endsWith('/') ? rest + 'index.html' : rest
    const r = await fetch(BASIS + p + '.enc', { cache: 'no-cache' })
    if (!r.ok) return new Response('nicht gefunden', { status: 404 })
    const klar = await entschl(k, new Uint8Array(await r.arrayBuffer()))
    return new Response(klar, { headers: { 'content-type': TYP[(p.split('.').pop() || '').toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' } })
  } catch (err) {
    if (err && err.name === 'OperationError') { await vergiss(); return gesperrt(req) }   // Passwort geaendert -> neu anmelden
    return new Response('Fehler: ' + (err && err.message), { status: 502 })
  }
}
