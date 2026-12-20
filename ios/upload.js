// Silent Drive backup for the iPhone web app, same helper and rules as Android (docs/FEATURE_DRIVE_SYNC.md):
// capture never waits for it, it never changes the photo, there is no status on screen (owner decision),
// and failures are only in a private log on this phone (localStorage 'upload_log').
// The helper opens a one-file Drive upload session; this page sends the stamped JPEG's exact bytes to it.
import { UPLOAD } from './config.js';
import { summary } from './setup.js';

export const uploadEnabled = () => !!UPLOAD.url;

export function deviceId() {
  let id = localStorage.getItem('deviceId');
  if (!/^[0-9a-f-]{36}$/.test(id || '')) { id = crypto.randomUUID(); localStorage.setItem('deviceId', id); }
  return id;
}

export function log(line) {
  const list = (() => { try { return JSON.parse(localStorage.getItem('upload_log') || '[]'); } catch { return []; } })();
  list.push(`${new Date().toISOString()} ${line}`);
  localStorage.setItem('upload_log', JSON.stringify(list.slice(-150)));
}

// ---------- MD5 (Drive reports md5Checksum; the helper wants it up front) ----------
const K = new Int32Array(64).map((_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
export function md5(bytes) {
  const n = bytes.length, total = ((n + 8) >>> 6) + 1 << 6;
  const m = new Uint8Array(total); m.set(bytes); m[n] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(total - 8, (n * 8) >>> 0, true); dv.setUint32(total - 4, Math.floor(n / 0x20000000), true);
  let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
  const w = new Int32Array(16);
  for (let off = 0; off < total; off += 64) {
    for (let j = 0; j < 16; j++) w[j] = dv.getInt32(off + j * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g; const r = i >> 4;
      if (r === 0) { f = (b & c) | (~b & d); g = i; }
      else if (r === 1) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (r === 2) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const t = d; d = c; c = b;
      const x = (a + f + K[i] + w[g]) | 0, s = S[(r << 2) | (i & 3)];
      b = (b + ((x << s) | (x >>> (32 - s)))) | 0; a = t;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((sh) => ((v >>> sh) & 255).toString(16).padStart(2, '0')).join('')).join('');
}

// ---------- camera reports (lens test text only; same "Camera reports" tab as Android) ----------
const REPORTS_KEY = 'camera_reports';
const waitingReports = () => { try { return JSON.parse(localStorage.getItem(REPORTS_KEY) || '[]'); } catch { return []; } };

/** Keeps the report on this phone until it is sent (at most 10 waiting). */
export function saveReport(kind, text, appVersion) {
  const list = waitingReports();
  list.push({ kind, text: String(text).slice(0, 8000), at: Date.now(), appVersion });
  localStorage.setItem(REPORTS_KEY, JSON.stringify(list.slice(-10)));
}

/** Sends waiting reports; returns true when none is left waiting. */
export async function sendReports() {
  if (!uploadEnabled() || !navigator.onLine) return false;
  let list = waitingReports();
  while (list.length) {
    const r = list[0];
    let reply;
    try {
      const res = await fetch(UPLOAD.url, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', cache: 'no-store',
        body: JSON.stringify({ action: 'report', client: 'web', deviceId: deviceId(), model: 'iPhone (web app)', appVersion: r.appVersion, kind: r.kind, text: r.text, at: r.at }),
      });
      reply = await res.json();
    } catch (e) { log(`camera report waiting: ${e.message || e}`); return false; }
    // A helper older than v10 refuses iPhone reports ("bad_request"): keep them up to 7 days for the new helper.
    const tooOld = Date.now() - (r.at || 0) > 7 * 24 * 60 * 60_000;
    if (reply.ok || (reply.error === 'bad_request' && tooOld)) {
      log(`camera report ${reply.ok ? 'sent' : 'refused: bad_request'}`);
      list = waitingReports().slice(1); localStorage.setItem(REPORTS_KEY, JSON.stringify(list));
    } else { log(`camera report waiting: ${reply.error}`); return false; }
  }
  return true;
}

// ---------- queue ----------
let running = false;

/** What the hospital sees in Drive's file details (same facts as the Android description). */
function description(p, profile) {
  const r = p.record, o = r.observation, a = r.assessment;
  const t = (ms) => new Date(ms).toLocaleString('en-IN', { timeZone: r.zoneId || undefined, dateStyle: 'medium', timeStyle: 'medium' });
  const lines = ['JNMC GEOTAG photo (backup copy)', `Taken: ${t(r.captureWallTimeMs)} (${r.zoneId})`];
  if (o && a.embedInPhoto) {
    lines.push(`Location: ${o.latitude.toFixed(6)}, ${o.longitude.toFixed(6)}`);
    if (o.horizontalAccuracyM != null) lines.push(`Reported accuracy: ±${Math.round(o.horizontalAccuracyM)} m`);
    lines.push(`Location reading at: ${t(o.wallClockTimeMs)} (web)`);
  } else lines.push('Location: not on this photo (no reading before the shutter)');
  lines.push(`Location status: ${a.status}`);
  if (r.placeTitle) lines.push(`Place: ${r.placeTitle}`);
  lines.push(`Source: ${r.captureSource === 'web-live-camera' ? 'JNMC GEOTAG camera (iPhone web app)' : 'iPhone camera app'}`);
  lines.push(`Phone: ${r.deviceModel || 'iPhone'}`, `App: ${r.appVersion}`);
  if (profile) lines.push(`Phone user (set on the phone): ${summary(profile)}`);
  return lines.join('\n');
}

async function askHelper(p, bytes, md5hex, profile) {
  const s = profile || {};
  const req = {
    action: 'start', client: 'web', captureId: p.id.toLowerCase(), name: p.name, size: bytes.length, md5: md5hex,
    deviceId: deviceId(), model: 'iPhone (web app)', appVersion: p.record.appVersion, description: description(p, profile),
    origin: location.origin,
    userType: s.type || '', staffName: s.name || '', mobile: s.mobile || '', staffRole: s.type === 'Patient attendant' ? s.type : s.role || '',
    designation: s.designation || '', staffDept: s.department || '', patientName: s.patientName || '', listed: !!s.listed,
    mobile2: s.mobile2 || '', treatingDoctor: s.treatingDoctor || '', ward: s.ward || '', uhid: s.uhid || '', remark: s.remark || '',
  };
  // text/plain keeps this a "simple" request (no CORS preflight), which Apps Script needs.
  const r = await fetch(UPLOAD.url, { method: 'POST', body: JSON.stringify(req), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow', cache: 'no-store' });
  if (!r.ok) throw new Error(`helper HTTP ${r.status}`);
  return r.json();
}

async function sendBytes(url, bytes) {
  const n = bytes.length;
  // Resume where Drive stopped if an earlier try was cut off.
  let from = 0;
  const probe = await fetch(url, { method: 'PUT', headers: { 'Content-Range': `bytes */${n}` }, cache: 'no-store' });
  if (probe.status === 200 || probe.status === 201) return probe.json();
  if (probe.status === 308) { const m = /bytes=0-(\d+)/.exec(probe.headers.get('Range') || ''); from = m ? +m[1] + 1 : 0; }
  else if (probe.status === 404 || probe.status === 410) throw Object.assign(new Error('session expired'), { expired: true });
  const r = await fetch(url, { method: 'PUT', body: bytes.slice(from), headers: { 'Content-Range': `bytes ${from}-${n - 1}/${n}` }, cache: 'no-store' });
  if (r.status === 200 || r.status === 201) return r.json();
  throw new Error(`upload HTTP ${r.status}`);
}

/**
 * Sends every photo not yet backed up, one at a time (one run at a time on this phone).
 * store: { all(), put(photo), remove(id) }. Deleted photos are removed for good once their backup is done.
 */
export async function uploadPending(store, getProfile) {
  if (!uploadEnabled() || running || !navigator.onLine) return;
  running = true;
  const lock = navigator.locks?.request ? (fn) => navigator.locks.request('jnmc-upload', { ifAvailable: true }, (l) => (l ? fn() : null)) : (fn) => fn();
  try {
    await lock(async () => {
      for (const p of await store.all()) {
        if (p.upload?.state === 'done') continue;
        if (p.upload?.state === 'refused' && Date.now() - (p.upload.at || 0) < 60 * 60_000) continue;
        try {
          const bytes = new Uint8Array(await p.stamped.arrayBuffer());
          const sum = md5(bytes);
          let reply = await askHelper(p, bytes, sum, getProfile());
          if (!reply.ok) {
            log(`${p.name}: helper said ${reply.error}`);
            p.upload = { state: 'refused', why: reply.error, at: Date.now() }; await store.put(p);
            if (['web_off', 'blocked', 'pending_approval'].includes(reply.error)) break; // same answer for every photo
            continue;
          }
          let file = reply.status === 'exists' ? { id: reply.fileId, md5Checksum: reply.md5, size: reply.size } : null;
          if (!file) {
            try { file = await sendBytes(reply.uploadUrl, bytes); } catch (e) {
              if (!e.expired) throw e;
              reply = await askHelper(p, bytes, sum, getProfile());
              file = reply.status === 'exists' ? { id: reply.fileId, md5Checksum: reply.md5 } : await sendBytes(reply.uploadUrl, bytes);
            }
          }
          if (file.md5Checksum && file.md5Checksum !== sum) { log(`${p.name}: Drive checksum differs`); continue; }
          log(`${p.name}: backed up (${bytes.length} bytes)`);
          if (p.deleted) await store.remove(p.id);
          else { p.upload = { state: 'done', fileId: file.id, at: Date.now() }; await store.put(p); }
        } catch (e) {
          log(`${p.name}: ${e.message || e}`);
          if (!navigator.onLine) break;
        }
      }
    });
  } finally { running = false; }
}
