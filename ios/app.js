// JNMC GEOTAG for iPhone (home-screen web app). Same rules as the Android app:
//  - the photo is taken in the app (live camera, frame grabbed at the tap) or with the iPhone's own camera,
//    taken just now (checked against the camera's own time);
//  - only a location reading observed AT OR BEFORE the photo's moment is embedded, never a later one;
//  - an older reading (up to 15 min) only if location kept running since it (corridor before the OT);
//  - truthful EXIF, no GPS tags at all when there is no usable fix; the unstamped original is kept.
// Photos stay on the phone (IndexedDB) until staff share or save them. No analytics, no accounts.
import { readExif, exifTimeToMs, exifLocal, buildExif, insertExif } from './exif.js';
import { openSetup, getProfile, ATTENDANT } from './setup.js';
import { openProfile, paintAvatar } from './profile.js';
import { uploadPending, uploadEnabled, deviceId, saveReport, sendReports } from './upload.js';
import { lensTest } from './lens.js';
import { onCampus, CAMPUS_TITLE, CAMPUS_ADDRESS, loadMap, mapCovers, drawCard, dateTimeText, coordinatesText } from './card.js';

const VERSION = '0.6.4';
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
    if ($('setup').hidden) startLocation();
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
const removePhoto = (id) => tx('readwrite', (s) => s.delete(id));
const storedPhotos = async () => ((await tx('readonly', (s) => s.getAll())) || []).sort((a, b) => b.captureWall - a.captureWall);
/** Photos shown in the app (deleted ones may wait hidden until their Drive backup is done). */
const allPhotos = async () => (await storedPhotos()).filter((p) => !p.deleted);
const uploadStore = { all: async () => (await storedPhotos()).reverse(), put: savePhoto, remove: removePhoto };
const backup = () => {
  sendReports().catch(() => {}); // waiting camera reports (phone and camera facts only)
  return getProfile() ? uploadPending(uploadStore, getProfile).catch(() => {}) : null; // after setup, so the hospital sees who sent it
};

/** Delete from this app. Never touches the Drive copy; a photo not yet backed up stays hidden until it is. */
async function deletePhotos(list) {
  for (const p of list) {
    if (!uploadEnabled() || p.upload?.state === 'done') await removePhoto(p.id);
    else { p.deleted = true; await savePhoto(p); }
  }
  backup();
}

const AUTO_DELETE_CHOICES = [0, 15, 30, 60];
const autoDays = () => { const d = +(localStorage.getItem('autoDeleteDays') || 0); return AUTO_DELETE_CHOICES.includes(d) ? d : 0; };
async function applyAutoDelete() {
  const days = autoDays(); if (!days) return;
  const cutoff = Date.now() - days * 86_400_000;
  const old = (await allPhotos()).filter((p) => p.captureWall < cutoff);
  if (old.length) await deletePhotos(old);
}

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

  const url = URL.createObjectURL(file);
  const img = new Image(); img.src = url; await img.decode();
  try {
    return await stampAndSave({
      id, source: img, srcW: img.naturalWidth, srcH: img.naturalHeight, original: file, originalBuf: buf,
      captureMs, timeSource, captureSource: 'web-camera', make: ex.make, model: ex.model,
      snap: snapshotAt(captureMs, l, returnMs), l, returnMs,
    });
  } finally { URL.revokeObjectURL(url); }
}

/** Stamps the card, writes truthful EXIF, verifies it and saves the photo with its record. */
async function stampAndSave(o) {
  const { id, captureMs, l, returnMs } = o;
  const { fix, continuous } = o.snap;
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

  let w = o.srcW, h = o.srcH;
  const scale = w * h > MAX_CANVAS ? Math.sqrt(MAX_CANVAS / (w * h)) : 1;
  w = Math.round(w * scale); h = Math.round(h * scale);
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(o.source, 0, 0, w, h);
  drawCard(ctx, w, h, content);
  const jpeg = new Uint8Array(await (await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92))).arrayBuffer());
  const app1 = buildExif({
    captureMs, captureId: id, make: o.make, model: o.model,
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
    captureSource: o.captureSource, captureTimeSource: o.timeSource, windowStartWallMs: l.wall, windowEndWallMs: returnMs,
    observation: fix && { latitude: fix.latitude, longitude: fix.longitude, horizontalAccuracyM: fix.accuracy, provider: 'web', wallClockTimeMs: fix.timeMs, altitudeM: fix.altitude },
    listeningContinuousSinceFix: continuous, assessment: { status: a.status, fixAgeMs: a.fixAgeMs, reason: a.reason, embedInPhoto: a.embed },
    placeTitle: emb ? content.title : null, placeAddress: content.address, placeSource: place?.source || null,
    appVersion: `web-${VERSION}`, deviceMake: o.make || null, deviceModel: o.model || null,
    originalSha256: await sha256(o.originalBuf), stampedSha256: await sha256(out), exifVerified,
    stampedWidth: w, stampedHeight: h, reducedForBrowser: scale < 1,
  };
  const photo = { id, captureWall: captureMs, name: fileName(captureMs, id), stamped, original: o.original, thumb, record };
  await savePhoto(photo);
  backup();
  return photo;
}

// ---------- live camera (in the app) ----------
let stream = null, facing = 'environment', camStarting = false, shooting = Promise.resolve(), zoomLevels = [];
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);

async function startCamera() {
  if (camStarting || document.hidden || !$('setup').hidden) return;
  if (!navigator.mediaDevices?.getUserMedia) { cameraUnavailable('This browser cannot show the camera here.'); return; }
  camStarting = true;
  stopCamera();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: facing }, width: { ideal: 4032 }, height: { ideal: 3024 } },
    });
    const v = $('live'); v.srcObject = stream; v.classList.toggle('mirror', facing === 'user');
    await v.play().catch(() => {});
    await new Promise((r) => (v.videoWidth ? r() : v.addEventListener('loadedmetadata', r, { once: true })));
    $('stage').style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
    $('startCam').hidden = true; $('shoot').disabled = false;
    setupZoom();
    render();
  } catch (e) {
    stream = null;
    cameraUnavailable(e && e.name === 'NotAllowedError'
      ? 'Camera blocked. Tap "Tap to start the camera", or allow Camera for this app in iPhone Settings.'
      : 'Camera could not start here. Use "iPhone camera".');
  } finally { camStarting = false; }
}

function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

/**
 * Brings the live camera back after the iPhone camera, the app switcher or a lens test (owner report 20 Dec 2026:
 * the screen stayed black after "iPhone camera" until the page was reloaded). iOS does not always send
 * "visibilitychange" when its camera sheet closes, and a camera started too early can stay black, so this checks
 * every second and restarts a missing, ended or frozen camera. After 4 failed restarts it waits for a tap.
 */
let camRetries = 0, camBadTicks = 0, lensTesting = false;
function cameraLooksDead() {
  if (!stream) return true;
  const t = stream.getVideoTracks()[0], v = $('live');
  return !t || t.readyState === 'ended' || t.muted || !v.videoWidth || v.paused;
}
function cameraWatchdog() {
  if (document.hidden || !$('setup').hidden || cameraOpen || camStarting || lensTesting || !$('startCam').hidden) { camBadTicks = 0; return; }
  if (!cameraLooksDead()) { camBadTicks = 0; camRetries = 0; return; }
  if (++camBadTicks < 2) return; // give a just-started camera a moment
  camBadTicks = 0;
  if (camRetries >= 4) { cameraUnavailable('Camera stopped. Tap "Tap to start the camera".'); camRetries = 0; return; }
  camRetries++;
  startCamera();
}
function cameraBackSoon() { camBadTicks = 0; setTimeout(cameraWatchdog, 700); }

function cameraUnavailable(msg) {
  $('startCam').hidden = false; $('shoot').disabled = true; $('zooms').hidden = true;
  $('stage').style.aspectRatio = '3 / 4';
  say(msg, true);
  render();
}

/** 1x / 2x / 4x buttons when the browser lets the page zoom the camera (newer iOS). */
function setupZoom() {
  const box = $('zooms'); box.innerHTML = ''; zoomLevels = [];
  const track = stream?.getVideoTracks()[0];
  const cap = track?.getCapabilities?.().zoom;
  if (!cap || !(cap.max > cap.min)) { box.hidden = true; return; }
  zoomLevels = [1, 2, 4].map((z) => z * cap.min).filter((z) => z <= cap.max);
  if (zoomLevels.length < 2) { box.hidden = true; return; }
  const current = track.getSettings().zoom ?? cap.min;
  for (const z of zoomLevels) {
    const b = document.createElement('button'); b.type = 'button';
    b.textContent = `${Math.round(z / cap.min)}x`;
    b.className = Math.abs(z - current) < 0.01 ? 'on' : '';
    b.onclick = async () => {
      try { await track.applyConstraints({ advanced: [{ zoom: z }] }); } catch { return; }
      [...box.children].forEach((x) => { x.className = x === b ? 'on' : ''; });
    };
    box.appendChild(b);
  }
  box.hidden = false;
}

/** Shutter: grabs the frame and the location snapshot at the moment of the tap, then stamps in the background. */
function shoot() {
  const v = $('live');
  if (!stream || !v.videoWidth) return;
  const captureMs = Date.now();
  const l = { wall: captureMs, epoch };
  const snap = snapshotAt(captureMs, l, captureMs); // only readings observed at or before the tap
  const w = v.videoWidth, h = v.videoHeight;
  const frame = document.createElement('canvas'); frame.width = w; frame.height = h;
  const fctx = frame.getContext('2d');
  if (facing === 'user') { fctx.translate(w, 0); fctx.scale(-1, 1); } // same as the mirrored preview
  fctx.drawImage(v, 0, 0, w, h);
  const f = $('flash'); f.hidden = false; setTimeout(() => { f.hidden = true; }, 120);
  const id = crypto.randomUUID();
  shooting = shooting.then(async () => {
    try {
      const original = await new Promise((r) => frame.toBlob(r, 'image/jpeg', 0.95));
      if (!original) throw new Error('Photo NOT saved: the phone could not encode it. Please retake.');
      const p = await stampAndSave({
        id, source: frame, srcW: w, srcH: h, original, originalBuf: await original.arrayBuffer(),
        captureMs, timeSource: 'tap', captureSource: 'web-live-camera',
        make: isIOS ? 'Apple' : null, model: isIOS ? 'iPhone' : null, snap, l, returnMs: captureMs,
      });
      frame.width = frame.height = 0;
      const a = p.record.assessment;
      say(a.embedInPhoto ? 'Saved ✓' : 'Saved — but WITHOUT location (no reading before the photo). Step near a window and retake if needed.', !a.embedInPhoto);
      await renderGrid();
    } catch (e) {
      say(e.message || 'Photo NOT saved', true);
    }
  });
}

// ---------- UI ----------
let notice = null, refreshing = false, selecting = false;
const selected = new Set();
const fmtAge = (ms) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);

function say(text, isError = false, ms = 0) {
  notice = { text, isError, at: Date.now() };
  const n = $('notice'); n.textContent = text; n.className = isError ? 'notice error' : 'notice'; n.hidden = false;
  clearTimeout(say.t); say.t = setTimeout(() => { n.hidden = true; }, ms || (isError ? 9000 : 5000));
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
  const v = $('live');
  // Same proportions as the camera frame, so the card sits exactly where it will be on the photo.
  const cw = 1080, ch = stream && v.videoWidth ? Math.round((cw * v.videoHeight) / v.videoWidth) : 1440;
  if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
  ctx.clearRect(0, 0, c.width, c.height);
  if (!stream) {
    const g = ctx.createLinearGradient(0, 0, 0, c.height); g.addColorStop(0, '#2b3a40'); g.addColorStop(1, '#11191c');
    ctx.fillStyle = g; ctx.fillRect(0, 0, c.width, c.height);
  }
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
  $('selCount').textContent = selected.size ? `${selected.size} photo${selected.size > 1 ? 's' : ''} selected` : 'Tap photos to select them';
  for (const id of ['shareDoc', 'sharePhoto', 'deleteSel']) $(id).disabled = !selected.size;
  $('select').textContent = selecting ? 'Cancel' : 'Select';
}

/**
 * Photo: shared as images (WhatsApp sends them as photos, Save Image puts them in Photos).
 * Full quality: shared as plain files, so WhatsApp sends a document and does not compress it.
 * The bytes are the same stamped JPEG either way (same name, same EXIF).
 */
async function share(photos, asDocument) {
  const make = (type) => photos.map((p) => new File([p.stamped], p.name, { type, lastModified: p.captureWall }));
  let files = make('image/jpeg');
  if (asDocument) {
    // Safari often refuses plain "document" files; then share the same JPEG and explain the two taps.
    const docs = make('application/octet-stream');
    if (navigator.canShare?.({ files: docs })) files = docs;
    else say('Full quality: in the menu tap "Save to Files". Then in WhatsApp tap + › Document › choose the photo.', false, 15000);
  }
  if (!navigator.share) {
    for (const f of files) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); }
    return;
  }
  try { await navigator.share({ files }); } catch (e) { if (e.name !== 'AbortError') say('Could not open sharing: ' + e.message, true); }
}

async function confirmDelete(list) {
  const one = list.length === 1;
  const ok = confirm(`Delete ${one ? 'this photo' : `${list.length} photos`}?\n\n${one ? 'It is' : 'They are'} removed from this app. Photos you have already shared on WhatsApp or saved to Photos/Files are not affected.`);
  if (!ok) return false;
  await deletePhotos(list);
  say(one ? 'Photo deleted' : `${list.length} photos deleted`);
  return true;
}

function openInfo() {
  $('info').hidden = false;
  $('infoVersion').textContent = `JNMC GEOTAG ${VERSION} (iPhone)`;
  const p = getProfile();
  paintAvatar($('infoAvatar'));
  $('infoName').textContent = p ? p.name : 'Phone user not set';
  $('infoUser').textContent = !p ? 'Tap to set up' : p.type === ATTENDANT ? `Patient attendant · ${p.patientName}` : [p.designation || p.role, p.department].filter(Boolean).join(' · ');
  const box = $('autoDel'); box.innerHTML = '';
  for (const d of AUTO_DELETE_CHOICES) {
    const b = document.createElement('button'); b.type = 'button';
    b.className = 'chip-opt' + (autoDays() === d ? ' on' : ''); b.textContent = d ? `${d} days` : 'Never';
    b.onclick = async () => { localStorage.setItem('autoDeleteDays', String(d)); openInfo(); await applyAutoDelete(); renderGrid(); };
    box.appendChild(b);
  }
  $('autoDelNote').textContent = autoDays() ? `Photos taken more than ${autoDays()} days ago are removed from this app when it opens.` : 'Photos stay in this app until you delete them.';
}

// ---------- Photos › ⓘ: check for updates, lens test, send to developer ----------
let swReg = null, lastLensText = null, updating = false;

function waitInstalled(w) {
  return new Promise((resolve) => {
    if (w.state === 'installed' || w.state === 'activated') return resolve(true);
    const t = setTimeout(() => resolve(false), 60_000);
    w.addEventListener('statechange', () => {
      if (w.state === 'installed' || w.state === 'activated') { clearTimeout(t); resolve(true); }
      if (w.state === 'redundant') { clearTimeout(t); resolve(false); }
    });
  });
}

async function checkUpdate() {
  const note = $('updateNote');
  if (updating) return;
  if (!swReg) { note.textContent = 'Updates need the app opened from the Home Screen in Safari.'; return; }
  if (!navigator.onLine) { note.textContent = 'No internet. Try again when the phone is online.'; return; }
  updating = true; note.textContent = 'Checking…';
  try {
    await swReg.update();
    const w = swReg.installing || swReg.waiting;
    if (!w) { note.textContent = `You have the latest version (${VERSION}).`; return; }
    note.textContent = 'Downloading the new version…';
    if (!(await waitInstalled(w))) { note.textContent = 'Could not download the new version. Try again.'; return; }
    note.textContent = 'Updating…';
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    (swReg.waiting || w).postMessage('skipWaiting');
    setTimeout(() => location.reload(), 4000); // if the browser does not report the switch
  } catch {
    note.textContent = 'Could not check for updates. Try again.';
  } finally { updating = false; }
}

async function runLensTest() {
  if (lensTesting) return;
  const btn = $('lensTest'), out = $('lensResult');
  lensTesting = true; btn.disabled = true; btn.textContent = 'Testing… (about 20 s)';
  $('sendReport').hidden = true; out.hidden = true;
  stopCamera(); // the test opens each camera itself
  let text;
  try { text = await lensTest(`web-${VERSION}`); } catch (e) { text = `Lens test failed: ${e?.name || ''} ${(e?.message || '').slice(0, 80)}`; }
  lensTesting = false; btn.disabled = false; btn.textContent = 'Test cameras again';
  lastLensText = text;
  out.textContent = text; out.hidden = false;
  $('sendReport').hidden = !uploadEnabled();
  $('reportNote').textContent = 'Sends only phone and camera facts (no photos, names or numbers).';
  startCamera();
}

async function sendLensReport() {
  if (!lastLensText) return;
  saveReport('manual', lastLensText, `web-${VERSION}`);
  $('sendReport').hidden = true;
  $('reportNote').textContent = 'Sending…';
  const sent = await sendReports().catch(() => false);
  $('reportNote').textContent = sent ? 'Sent to the developer ✓' : 'Saved. It will be sent when the phone is online.';
}

const STATUS_TEXT = { FRESH_FIX: 'Live location', DEGRADED_FIX: 'Location (low accuracy)', STALE_FIX: 'Last location', NO_FIX: 'No location' };
function openViewer(p) {
  const v = $('viewer'); v.hidden = false;
  $('viewerImg').src = URL.createObjectURL(p.stamped);
  const r = p.record, a = r.assessment;
  $('viewerInfo').textContent = `${STATUS_TEXT[a.status] || a.status}${a.embedInPhoto ? '' : ' — no location on this photo'} · ${r.exifVerified ? 'details checked' : 'details NOT verified'}`;
  $('viewerPhoto').onclick = () => share([p], false);
  $('viewerDoc').onclick = () => share([p], true);
  $('viewerDelete').onclick = async () => { if (await confirmDelete([p])) { $('viewer').hidden = true; renderGrid(); } };
}

function bind() {
  const cam = $('cam');
  cam.addEventListener('click', () => { stopCamera(); cameraOpen = true; launch = { wall: Date.now(), epoch }; });
  cam.addEventListener('change', async () => {
    const file = cam.files[0]; const returnMs = Date.now(); const l = launch;
    cameraOpen = false; cam.value = ''; cameraBackSoon();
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
  $('shoot').onclick = shoot;
  $('startCam').onclick = startCamera;
  $('flip').onclick = () => { facing = facing === 'environment' ? 'user' : 'environment'; startCamera(); };
  // iOS stops the page camera in the background; restart it when the app is back (also after the iPhone camera).
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); else setTimeout(startCamera, 600); });
  // The iPhone camera sheet closed without a photo ("Cancel"), or the page got focus back without a
  // visibilitychange: the live camera comes back (see cameraWatchdog).
  cam.addEventListener('cancel', () => { cameraOpen = false; cameraBackSoon(); });
  const back = () => {
    if (cameraOpen) setTimeout(() => { if (cameraOpen && !cam.files.length) cameraOpen = false; cameraBackSoon(); }, 1500);
    else cameraBackSoon();
  };
  window.addEventListener('focus', back);
  window.addEventListener('pageshow', back);
  setInterval(cameraWatchdog, 1000);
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
  const chosen = async () => (await allPhotos()).filter((p) => selected.has(p.id));
  $('sharePhoto').onclick = async () => share(await chosen(), false);
  $('shareDoc').onclick = async () => share(await chosen(), true);
  $('deleteSel').onclick = async () => { if (await confirmDelete(await chosen())) { selecting = false; selected.clear(); renderGrid(); updateShareBar(); } };
  $('infoBtn').onclick = openInfo;
  $('checkUpdate').onclick = checkUpdate;
  $('lensTest').onclick = runLensTest;
  $('sendReport').onclick = sendLensReport;
  $('infoClose').onclick = () => { $('info').hidden = true; };
  $('info').onclick = (e) => { if (e.target === $('info')) $('info').hidden = true; };
  // Profile (0.6.4 web): the round picture in the top bar, or the card in App info.
  const profileChanged = () => { paintAvatar($('avatar')); if (!$('info').hidden) openInfo(); backup(); };
  $('avatar').onclick = () => openProfile(profileChanged);
  $('infoProfile').onclick = () => openProfile(profileChanged);
  window.addEventListener('online', backup);
  $('viewerClose').onclick = () => { $('viewer').hidden = true; };
  $('installClose').onclick = () => { $('install').hidden = true; localStorage.setItem('installHint', 'no'); };
}

async function main() {
  $('version').textContent = `JNMC GEOTAG web ${VERSION}`;
  bind();
  await loadMap('./campus_map.bin');
  $('shoot').disabled = true;
  deviceId();
  const go = () => { paintAvatar($('avatar')); startLocation(); startCamera(); };
  if (getProfile()) go(); else openSetup(go);
  render(); setInterval(render, 1000);
  await applyAutoDelete();
  renderGrid(); updateShareBar();
  backup(); setInterval(backup, 5 * 60_000);
  navigator.storage?.persist?.();
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (!standalone && /iPhone|iPad|iPod/.test(navigator.userAgent) && localStorage.getItem('installHint') !== 'no') $('install').hidden = false;
  if ('serviceWorker' in navigator) {
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading && $('update').hidden === false) { reloading = true; location.reload(); } });
    const reg = await navigator.serviceWorker.register('./sw.js').catch(() => null);
    swReg = reg;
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
export { processPhoto, onPosition, snapshotAt, assess, shoot };
export const debugState = () => ({ epoch, best, fixes: fixes.length });
