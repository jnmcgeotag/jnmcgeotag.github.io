// JNMC GEOTAG for iPhone (home-screen web app). Same rules as the Android app:
//  - the photo comes from the iPhone's own camera, taken just now (checked against the camera's own time);
//  - only a location reading observed AT OR BEFORE the photo's moment is embedded, never a later one;
//  - an older reading (up to 15 min) only if location kept running since it (corridor before the OT);
//  - truthful EXIF, no GPS tags at all when there is no usable fix; the unstamped original is kept.
// Photos stay on the phone (IndexedDB) until staff share or save them. No analytics, no accounts.
import { readExif, exifTimeToMs, exifLocal, buildExif, insertExif } from './exif.js';
import { onCampus, CAMPUS_TITLE, CAMPUS_ADDRESS, loadMap, mapCovers, drawCard, dateTimeText, coordinatesText } from './card.js';

const VERSION = '0.5.0';
const POLICY = { freshMs: 30_000, goodAccuracyM: 100, preferNewerAfterMs: 10_000, reuseMaxMs: 15 * 60_000, cameraMaxMs: 5 * 60_000 };
const $ = (id) => document.getElementById(id);

// ---------- location ----------
const fixes = [];
let best = null, epoch = 0, locError = null, watchId = null, cameraOpen = false, launch = null, hiddenAt = null;

function isBetter(c, cur) {
  if (!cur) return true;
  if (c.timeMs < cur.timeMs) return false;
  const ca = c.accuracy ?? Infinity, ba = cur.accuracy ?? Infinity;
  return ca <= ba || c.timeMs - cur.timeMs > POLICY.preferNewerAfterMs;
}

function onPosition(pos) {
  const c = pos.coords;
  if (!(Math.abs(c.latitude) <= 90 && Math.abs(c.longitude) <= 180) || (c.latitude === 0 && c.longitude === 0)) return;
  if (c.accuracy != null && !(c.accuracy > 0)) return;
  const obs = {
    latitude: c.latitude, longitude: c.longitude, accuracy: c.accuracy ?? null,
    altitude: c.altitude ?? null, timeMs: pos.timestamp || Date.now(), receivedMs: Date.now(), epoch,
  };
  locError = null;
  fixes.push(obs);
  const cutoff = Date.now() - 30 * 60_000;
  while (fixes.length > 1 && fixes[0].receivedMs < cutoff) fixes.shift();
  if (isBetter(obs, best)) best = obs;
  render();
}

function onLocationError(e) {
  if (e.code === 1) { locError = 'denied'; epoch++; }
  render();
}

function startLocation() {
  if (!('geolocation' in navigator)) { locError = 'unsupported'; return; }
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = navigator.geolocation.watchPosition(onPosition, onLocationError, { enableHighAccuracy: true, maximumAge: 0, timeout: 60_000 });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    // Leaving the app breaks "continuous listening" — except a short visit to our own camera.
    hiddenAt = Date.now();
    if (!cameraOpen) epoch++;
  } else {
    if (cameraOpen && hiddenAt && Date.now() - hiddenAt > POLICY.cameraMaxMs) epoch++;
    hiddenAt = null;
    startLocation();
    if (cameraOpen) setTimeout(() => { if (cameraOpen && !$('cam').files.length) cameraOpen = false; }, 1500);
  }
});

/** Best reading observed at or before captureMs, and whether listening was unbroken since it. */
function snapshotAt(captureMs, l, returnMs) {
  let pick = null;
  for (const f of fixes) if (f.timeMs <= captureMs && isBetter(f, pick)) pick = f;
  const continuous = !!pick && pick.epoch === l.epoch && returnMs - l.wall <= POLICY.cameraMaxMs;
  return { fix: pick, continuous };
}

function assess(fix, captureMs, continuous) {
  if (!fix) return { status: 'NO_FIX', fixAgeMs: null, embed: false, reason: 'No location reading was available at capture' };
  const age = captureMs - fix.timeMs;
  if (age > POLICY.freshMs) {
    const embed = continuous && age <= POLICY.reuseMaxMs;
    return { status: 'STALE_FIX', fixAgeMs: age, embed, reason: embed ? `Last reading ${Math.round(age / 1000)} s before the photo, location kept running` : `Last reading ${Math.round(age / 60000)} min old, not usable` };
  }
  if (fix.accuracy == null) return { status: 'DEGRADED_FIX', fixAgeMs: age, embed: true, reason: 'Accuracy not reported' };
  if (fix.accuracy > POLICY.goodAccuracyM) return { status: 'DEGRADED_FIX', fixAgeMs: age, embed: true, reason: `Reported accuracy ±${Math.round(fix.accuracy)} m` };
  return { status: 'FRESH_FIX', fixAgeMs: age, embed: true, reason: `Fix ${Math.round(age / 1000)} s old, reported accuracy ±${Math.round(fix.accuracy)} m` };
}

// ---------- place names (describe the embedded coordinates only) ----------
function loadPlaces() { try { return JSON.parse(localStorage.getItem('places') || '[]'); } catch { return []; } }
function cachedPlace(lat, lon) {
  if (onCampus(lat, lon)) return { title: CAMPUS_TITLE, address: CAMPUS_ADDRESS, source: 'campus-outline' };
  if (mapCovers(lat, lon)) return { title: 'Aligarh, Uttar Pradesh, India', address: null, source: 'area' };
  let near = null, bestD = 150;
  for (const p of loadPlaces()) {
    const d = Math.hypot((p.lat - lat) * 110574, (p.lon - lon) * 111320 * Math.cos((lat * Math.PI) / 180));
    if (d < bestD) { bestD = d; near = p; }
  }
  return near ? { title: near.title, address: near.address, source: 'cache' } : null;
}
async function placeFor(lat, lon) {
  const c = cachedPlace(lat, lon);
  if (c || !navigator.onLine) return c;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&accept-language=en&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, { signal: ctl.signal });
    clearTimeout(t);
    const j = await r.json(), a = j.address || {};
    const city = a.city || a.town || a.village || a.suburb || a.county;
    const title = [city, a.state, a.country].filter(Boolean).join(', ');
    if (!title) return null;
    const list = loadPlaces(); list.push({ lat, lon, title, address: j.display_name || null });
    localStorage.setItem('places', JSON.stringify(list.slice(-200)));
    return { title, address: j.display_name || null, source: 'lookup' };
  } catch { return null; }
}

// ---------- storage ----------
let dbp = null;
function db() {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('jnmc-geotag', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('photos', mode); const req = fn(t.objectStore('photos'));
    t.oncomplete = () => res(req?.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const savePhoto = (p) => tx('readwrite', (s) => s.put(p));
const allPhotos = async () => ((await tx('readonly', (s) => s.getAll())) || []).sort((a, b) => b.captureWall - a.captureWall);

async function sha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const pad = (n) => String(n).padStart(2, '0');
function fileName(ms, id) {
  const d = new Date(ms);
  return `GeoProof_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${id.slice(0, 8)}.jpg`;
}

// ---------- capture ----------
const MAX_CANVAS = 16_000_000; // iOS Safari canvas limit is about 16.7 megapixels

async function processPhoto(file, l, returnMs) {
  const id = crypto.randomUUID();
  const buf = await file.arrayBuffer();
  const ex = readExif(buf);
  const slack = 2000;
  const inWindow = (t) => t != null && t >= l.wall - slack && t <= returnMs + slack;
  const clamp = (t) => Math.min(Math.max(t, l.wall), returnMs);
  const exifMs = exifTimeToMs(ex.dateTimeOriginal, ex.offsetTimeOriginal, ex.subSecTimeOriginal);
  let captureMs, timeSource;
  if (inWindow(exifMs)) { captureMs = clamp(exifMs); timeSource = 'exif'; }
  else if (exifMs == null && inWindow(file.lastModified)) { captureMs = clamp(file.lastModified); timeSource = 'file-time'; }
  else throw new Error('Only a photo taken just now with the camera can be geotagged. Please take the photo again.');

  const { fix, continuous } = snapshotAt(captureMs, l, returnMs);
  const a = assess(fix, captureMs, continuous);
  const emb = a.embed ? fix : null;
  const place = emb ? await placeFor(emb.latitude, emb.longitude) : null;
  const content = {
    title: emb ? (place?.title || 'GPS Location') : 'Location not available',
    address: emb ? place?.address || null : null,
    coordinates: emb ? coordinatesText(emb.latitude, emb.longitude) : null,
    dateTime: dateTimeText(captureMs),
    lat: emb?.latitude ?? null, lon: emb?.longitude ?? null,
  };

  const url = URL.createObjectURL(file);
  const img = new Image(); img.src = url; await img.decode();
  let w = img.naturalWidth, h = img.naturalHeight;
  const scale = w * h > MAX_CANVAS ? Math.sqrt(MAX_CANVAS / (w * h)) : 1;
  w = Math.round(w * scale); h = Math.round(h * scale);
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  URL.revokeObjectURL(url);
  drawCard(ctx, w, h, content);
  const jpeg = new Uint8Array(await (await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92))).arrayBuffer());
  const app1 = buildExif({
    captureMs, captureId: id, make: ex.make, model: ex.model,
    fix: emb && { latitude: emb.latitude, longitude: emb.longitude, accuracy: emb.accuracy, altitude: emb.altitude, timeMs: emb.timeMs },
  });
  const out = insertExif(jpeg, app1);
  const back = readExif(out.buffer);
  const exifVerified = back.dateTimeOriginal === exifLocal(captureMs) &&
    (emb ? Math.abs(back.latitude - emb.latitude) < 1e-6 && Math.abs(back.longitude - emb.longitude) < 1e-6 : back.latitude === undefined);

  const tw = 360, th = Math.round((h / w) * tw);
  const tc = document.createElement('canvas'); tc.width = tw; tc.height = th;
  tc.getContext('2d').drawImage(canvas, 0, 0, tw, th);
  const thumb = await new Promise((r) => tc.toBlob(r, 'image/jpeg', 0.75));
  canvas.width = canvas.height = 0;

  const stamped = new Blob([out], { type: 'image/jpeg' });
  const record = {
    schema: 3, captureId: id, captureWallTimeMs: captureMs, zoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    captureSource: 'web-camera', captureTimeSource: timeSource, windowStartWallMs: l.wall, windowEndWallMs: returnMs,
    observation: fix && { latitude: fix.latitude, longitude: fix.longitude, horizontalAccuracyM: fix.accuracy, provider: 'web', wallClockTimeMs: fix.timeMs, altitudeM: fix.altitude },
    listeningContinuousSinceFix: continuous, assessment: { status: a.status, fixAgeMs: a.fixAgeMs, reason: a.reason, embedInPhoto: a.embed },
    placeTitle: emb ? content.title : null, placeAddress: content.address, placeSource: place?.source || null,
    appVersion: `web-${VERSION}`, deviceMake: ex.make || null, deviceModel: ex.model || null,
    originalSha256: await sha256(buf), stampedSha256: await sha256(out), exifVerified,
    stampedWidth: w, stampedHeight: h, reducedForBrowser: scale < 1,
  };
  const photo = { id, captureWall: captureMs, name: fileName(captureMs, id), stamped, original: file, thumb, record };
  await savePhoto(photo);
  return photo;
}

// ---------- UI ----------
let notice = null, refreshing = false, selecting = false;
const selected = new Set();
const fmtAge = (ms) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);

function say(text, isError = false) {
  notice = { text, isError, at: Date.now() };
  const n = $('notice'); n.textContent = text; n.className = isError ? 'notice error' : 'notice'; n.hidden = false;
  clearTimeout(say.t); say.t = setTimeout(() => { n.hidden = true; }, isError ? 9000 : 5000);
}

function chipState() {
  if (locError === 'unsupported') return ['off', 'Location not available on this browser'];
  if (locError === 'denied') return ['off', 'Location blocked · tap for help'];
  if (!best) return ['searching', 'Searching location…'];
  const age = Date.now() - best.timeMs;
  const acc = best.accuracy != null ? ` ±${Math.round(best.accuracy)} m` : '';
  if (age <= POLICY.freshMs) return ['live', `Live location${acc}`];
  if (age <= POLICY.reuseMaxMs && best.epoch === epoch) return ['last', `Last location · ${fmtAge(age)} ago`];
  return ['searching', 'No recent location · tap ⟳'];
}

let previewPlace = null, previewPlaceFor = null;
function render() {
  const [cls, text] = chipState();
  const chip = $('chip'); chip.className = `chip ${cls}`; $('chipText').textContent = text;
  // Live preview of the card, exactly as it would be stamped now.
  const now = Date.now();
  const usable = best && (now - best.timeMs <= POLICY.freshMs || (now - best.timeMs <= POLICY.reuseMaxMs && best.epoch === epoch)) ? best : null;
  if (usable && (!previewPlaceFor || Math.hypot(previewPlaceFor[0] - usable.latitude, previewPlaceFor[1] - usable.longitude) > 0.0005)) {
    previewPlaceFor = [usable.latitude, usable.longitude];
    previewPlace = cachedPlace(usable.latitude, usable.longitude);
    if (!previewPlace) placeFor(usable.latitude, usable.longitude).then((p) => { previewPlace = p; });
  }
  const c = $('preview'), ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, c.height); g.addColorStop(0, '#2b3a40'); g.addColorStop(1, '#11191c');
  ctx.fillStyle = g; ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.font = '600 44px -apple-system, Roboto, Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('Your photo appears here', c.width / 2, c.height * 0.36); ctx.textAlign = 'start';
  drawCard(ctx, c.width, c.height, {
    title: usable ? previewPlace?.title || 'GPS Location' : 'Location not available',
    address: usable ? previewPlace?.address || null : null,
    coordinates: usable ? coordinatesText(usable.latitude, usable.longitude) : null,
    dateTime: dateTimeText(now), lat: usable?.latitude ?? null, lon: usable?.longitude ?? null,
  });
}

async function renderGrid() {
  const list = await allPhotos();
  const grid = $('grid'); grid.innerHTML = '';
  $('empty').hidden = list.length > 0;
  $('count').textContent = list.length ? `${list.length}` : '';
  for (const p of list) {
    const b = document.createElement('button');
    b.className = 'tile' + (selected.has(p.id) ? ' sel' : '');
    b.setAttribute('aria-label', `Photo, ${new Date(p.captureWall).toLocaleString()}${selecting ? (selected.has(p.id) ? ', selected' : ', not selected') : ''}`);
    const im = document.createElement('img'); im.src = URL.createObjectURL(p.thumb); im.alt = ''; b.appendChild(im);
    if (selecting) { const t = document.createElement('span'); t.className = 'tick'; t.textContent = selected.has(p.id) ? '✓' : ''; b.appendChild(t); }
    b.onclick = () => { if (selecting) { selected.has(p.id) ? selected.delete(p.id) : selected.add(p.id); renderGrid(); updateShareBar(); } else openViewer(p); };
    grid.appendChild(b);
  }
}

function updateShareBar() {
  $('sharebar').hidden = !selecting;
  $('shareSel').textContent = selected.size ? `Share ${selected.size} photo${selected.size > 1 ? 's' : ''}` : 'Select photos';
  $('shareSel').disabled = !selected.size;
  $('select').textContent = selecting ? 'Cancel' : 'Select';
}

async function share(photos) {
  const files = photos.map((p) => new File([p.stamped], p.name, { type: 'image/jpeg', lastModified: p.captureWall }));
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); } catch (e) { if (e.name !== 'AbortError') say('Could not open sharing: ' + e.message, true); }
  } else {
    for (const f of files) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); }
  }
}

const STATUS_TEXT = { FRESH_FIX: 'Live location', DEGRADED_FIX: 'Location (low accuracy)', STALE_FIX: 'Last location', NO_FIX: 'No location' };
function openViewer(p) {
  const v = $('viewer'); v.hidden = false;
  $('viewerImg').src = URL.createObjectURL(p.stamped);
  const r = p.record, a = r.assessment;
  $('viewerInfo').textContent = `${STATUS_TEXT[a.status] || a.status}${a.embedInPhoto ? '' : ' — no location on this photo'} · ${r.exifVerified ? 'details checked' : 'details NOT verified'}`;
  $('viewerShare').onclick = () => share([p]);
}

function bind() {
  const cam = $('cam');
  cam.addEventListener('click', () => { cameraOpen = true; launch = { wall: Date.now(), epoch }; });
  cam.addEventListener('change', async () => {
    const file = cam.files[0]; const returnMs = Date.now(); const l = launch;
    cameraOpen = false; cam.value = '';
    if (!file || !l) return;
    $('busy').hidden = false;
    try {
      const p = await processPhoto(file, l, returnMs);
      const a = p.record.assessment;
      say(a.embedInPhoto ? 'Saved ✓  Tap the photo to share or save it to Photos.' : 'Saved — but WITHOUT location (no reading before the photo). Step near a window and retake if needed.', !a.embedInPhoto);
      await renderGrid();
    } catch (e) {
      say(e.message || 'Photo NOT saved', true);
    } finally { $('busy').hidden = true; }
  });
  $('refresh').onclick = () => {
    if (!('geolocation' in navigator) || refreshing) return;
    refreshing = true; $('refresh').classList.add('spin');
    const before = best;
    navigator.geolocation.getCurrentPosition((pos) => {
      onPosition(pos); refreshing = false; $('refresh').classList.remove('spin');
      say(best && best !== before ? `Location updated${best.accuracy ? ` ±${Math.round(best.accuracy)} m` : ''}` : 'Location checked');
    }, (e) => {
      onLocationError(e); refreshing = false; $('refresh').classList.remove('spin');
      say(best ? `No new location here — keeping last location (${fmtAge(Date.now() - best.timeMs)} ago)` : 'No location found — step near a window or outside and tap ⟳ again', true);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 });
  };
  $('chip').onclick = () => {
    if (locError === 'denied') alert('Location is blocked for this app.\n\niPhone Settings › Privacy & Security › Location Services › Safari Websites › "While Using the App", and turn on Precise Location.\nThen open JNMC GEOTAG again.');
  };
  $('select').onclick = () => { selecting = !selecting; selected.clear(); renderGrid(); updateShareBar(); };
  $('shareSel').onclick = async () => { const list = (await allPhotos()).filter((p) => selected.has(p.id)); share(list); };
  $('viewerClose').onclick = () => { $('viewer').hidden = true; };
  $('installClose').onclick = () => { $('install').hidden = true; localStorage.setItem('installHint', 'no'); };
}

async function main() {
  $('version').textContent = `JNMC GEOTAG web ${VERSION}`;
  bind();
  await loadMap('./campus_map.bin');
  startLocation();
  render(); setInterval(render, 1000);
  renderGrid(); updateShareBar();
  navigator.storage?.persist?.();
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (!standalone && /iPhone|iPad|iPod/.test(navigator.userAgent) && localStorage.getItem('installHint') !== 'no') $('install').hidden = false;
  if ('serviceWorker' in navigator) {
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading && $('update').hidden === false) { reloading = true; location.reload(); } });
    const reg = await navigator.serviceWorker.register('./sw.js').catch(() => null);
    setInterval(() => reg?.update().catch(() => {}), 60 * 60_000);
    reg?.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) {
          const b = $('update'); b.hidden = false; b.onclick = () => w.postMessage('skipWaiting');
        }
      });
    });
  }
}
main();

// For automated checks of the pipeline (no effect on normal use).
export { processPhoto, onPosition, snapshotAt, assess };
export const debugState = () => ({ epoch, best, fixes: fixes.length });
