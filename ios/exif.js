// Minimal EXIF reader/writer for JPEG (big-endian TIFF). Writes the same truthful tags as the Android app:
// date/time with offset, ImageUniqueID = capture ID, camera Make/Model, and GPS only when a genuine fix is embedded.

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

/** Reads a few tags from a JPEG's EXIF block. Returns {} when there is none. */
export function readExif(buffer) {
  const v = new DataView(buffer);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return {};
  let p = 2;
  while (p + 4 <= v.byteLength) {
    const marker = v.getUint16(p);
    const len = v.getUint16(p + 2);
    if (marker === 0xffda || (marker & 0xff00) !== 0xff00) break;
    if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) return parseTiff(v, p + 10);
    p += 2 + len;
  }
  return {};
}

function parseTiff(v, t) {
  const le = v.getUint16(t) === 0x4949;
  const u16 = (o) => v.getUint16(t + o, le), u32 = (o) => v.getUint32(t + o, le);
  const out = {};
  const readIfd = (off, names) => {
    const tags = {};
    if (off <= 0 || t + off + 2 > v.byteLength) return tags;
    const n = u16(off);
    for (let i = 0; i < n; i++) {
      const e = off + 2 + i * 12;
      if (t + e + 12 > v.byteLength) break;
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      const size = (TYPE_SIZE[type] || 1) * count;
      const at = size <= 4 ? e + 8 : u32(e + 8);
      if (t + at + size > v.byteLength) continue;
      let val;
      if (type === 2) { let s = ''; for (let k = 0; k < count; k++) { const c = v.getUint8(t + at + k); if (!c) break; s += String.fromCharCode(c); } val = s; }
      else if (type === 3) val = count === 1 ? u16(at) : Array.from({ length: count }, (_, k) => u16(at + 2 * k));
      else if (type === 4) val = count === 1 ? u32(at) : Array.from({ length: count }, (_, k) => u32(at + 4 * k));
      else if (type === 5) val = Array.from({ length: count }, (_, k) => u32(at + 8 * k) / (u32(at + 8 * k + 4) || 1));
      else val = Array.from({ length: Math.min(count, 64) }, (_, k) => v.getUint8(t + at + k));
      tags[names[tag] || tag] = val;
    }
    return tags;
  };
  const ifd0 = readIfd(u32(4), { 0x010f: 'Make', 0x0110: 'Model', 0x0112: 'Orientation', 0x8769: 'ExifIFD', 0x8825: 'GPSIFD' });
  const exif = ifd0.ExifIFD ? readIfd(ifd0.ExifIFD, { 0x9003: 'DateTimeOriginal', 0x9011: 'OffsetTimeOriginal', 0x9291: 'SubSecTimeOriginal', 0xa420: 'ImageUniqueID' }) : {};
  const gps = ifd0.GPSIFD ? readIfd(ifd0.GPSIFD, { 1: 'LatRef', 2: 'Lat', 3: 'LonRef', 4: 'Lon', 0x1f: 'HPosErr' }) : {};
  Object.assign(out, { make: ifd0.Make, model: ifd0.Model, orientation: ifd0.Orientation }, {
    dateTimeOriginal: exif.DateTimeOriginal, offsetTimeOriginal: exif.OffsetTimeOriginal,
    subSecTimeOriginal: exif.SubSecTimeOriginal, imageUniqueId: exif.ImageUniqueID,
  });
  if (gps.Lat && gps.Lon) {
    const dms = (a) => a[0] + a[1] / 60 + a[2] / 3600;
    out.latitude = dms(gps.Lat) * (gps.LatRef === 'S' ? -1 : 1);
    out.longitude = dms(gps.Lon) * (gps.LonRef === 'W' ? -1 : 1);
  }
  return out;
}

/** EXIF "yyyy:MM:dd HH:mm:ss" (+ optional "+05:30", sub-seconds) → epoch ms; without offset = phone's local time. */
export function exifTimeToMs(dateTime, offset, subSec) {
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec((dateTime || '').trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  if (y < 2000 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  let ms;
  const o = /^([+-])(\d{2}):(\d{2})$/.exec((offset || '').trim());
  if (o) ms = Date.UTC(y, mo - 1, d, h, mi, s) - (o[1] === '-' ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3])) * 60000;
  else ms = new Date(y, mo - 1, d, h, mi, s).getTime();
  const sub = (subSec || '').trim();
  if (/^\d+$/.test(sub)) ms += Number((sub + '00').slice(0, 3));
  return ms;
}

// ---- writing ----

const enc = new TextEncoder();
const ascii = (s) => { const b = enc.encode(s); const out = new Uint8Array(b.length + 1); out.set(b); return out; };
const u16be = (...xs) => { const b = new Uint8Array(2 * xs.length); const v = new DataView(b.buffer); xs.forEach((x, i) => v.setUint16(2 * i, x)); return b; };
const u32be = (...xs) => { const b = new Uint8Array(4 * xs.length); const v = new DataView(b.buffer); xs.forEach((x, i) => v.setUint32(4 * i, x)); return b; };
const rational = (...pairs) => u32be(...pairs.flat());
const entry = (tag, type, data, count) => ({ tag, type, data, count: count ?? data.length / TYPE_SIZE[type] });

function encodeIfd(entries, base) {
  entries.sort((a, b) => a.tag - b.tag);
  const n = entries.length, head = 2 + 12 * n + 4;
  let dataLen = 0;
  for (const e of entries) if (e.data.length > 4) dataLen += e.data.length + (e.data.length & 1);
  const buf = new Uint8Array(head + dataLen), v = new DataView(buf.buffer);
  v.setUint16(0, n);
  let off = head;
  entries.forEach((e, i) => {
    const p = 2 + 12 * i;
    v.setUint16(p, e.tag); v.setUint16(p + 2, e.type); v.setUint32(p + 4, e.count);
    if (e.data.length <= 4) buf.set(e.data, p + 8);
    else { v.setUint32(p + 8, base + off); buf.set(e.data, off); off += e.data.length + (e.data.length & 1); }
  });
  return buf;
}

const pad2 = (n) => String(n).padStart(2, '0');
export function exifLocal(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}:${pad2(d.getMonth() + 1)}:${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
export function exifOffset(ms) {
  const off = -new Date(ms).getTimezoneOffset();
  const a = Math.abs(off);
  return `${off >= 0 ? '+' : '-'}${pad2(Math.floor(a / 60))}:${pad2(a % 60)}`;
}

function dmsRational(deg) {
  const a = Math.abs(deg);
  let d = Math.floor(a), mf = (a - d) * 60, m = Math.floor(mf), s = Math.round((mf - m) * 60 * 10000);
  if (s >= 600000) { s -= 600000; m += 1; }
  if (m >= 60) { m -= 60; d += 1; }
  return rational([d, 1], [m, 1], [s, 10000]);
}

/**
 * Builds the APP1 EXIF segment.
 * f = { captureMs, captureId, make, model, fix: {latitude, longitude, accuracy, altitude, timeMs} | null }
 */
export function buildExif(f) {
  const dt = ascii(exifLocal(f.captureMs)), off = ascii(exifOffset(f.captureMs));
  const sub = ascii(String(f.captureMs % 1000).padStart(3, '0'));
  const ifd0 = [entry(0x0112, 3, u16be(1, 0), 1), entry(0x0132, 2, dt), entry(0x8769, 4, u32be(0))];
  if (f.make) ifd0.push(entry(0x010f, 2, ascii(f.make)));
  if (f.model) ifd0.push(entry(0x0110, 2, ascii(f.model)));
  if (f.fix) ifd0.push(entry(0x8825, 4, u32be(0)));
  const exif = [
    entry(0x9000, 7, enc.encode('0232')), entry(0x9003, 2, dt), entry(0x9004, 2, dt),
    entry(0x9010, 2, off), entry(0x9011, 2, off), entry(0x9012, 2, off),
    entry(0x9290, 2, sub), entry(0x9291, 2, sub), entry(0x9292, 2, sub),
    entry(0xa420, 2, ascii(f.captureId.replace(/-/g, ''))),
  ];
  let gps = null;
  if (f.fix) {
    const g = f.fix, t = new Date(g.timeMs);
    gps = [
      entry(0x0000, 1, new Uint8Array([2, 3, 0, 0])),
      entry(0x0001, 2, ascii(g.latitude >= 0 ? 'N' : 'S')), entry(0x0002, 5, dmsRational(g.latitude)),
      entry(0x0003, 2, ascii(g.longitude >= 0 ? 'E' : 'W')), entry(0x0004, 5, dmsRational(g.longitude)),
      entry(0x0007, 5, rational([t.getUTCHours(), 1], [t.getUTCMinutes(), 1], [t.getUTCSeconds() * 1000 + t.getUTCMilliseconds(), 1000])),
      entry(0x0012, 2, ascii('WGS-84')),
      entry(0x001b, 7, new Uint8Array([...enc.encode('ASCII'), 0, 0, 0, ...enc.encode('WEB')])),
      entry(0x001d, 2, ascii(`${t.getUTCFullYear()}:${pad2(t.getUTCMonth() + 1)}:${pad2(t.getUTCDate())}`)),
    ];
    if (g.accuracy != null && isFinite(g.accuracy)) gps.push(entry(0x001f, 5, rational([Math.round(g.accuracy * 100), 100])));
    if (g.altitude != null && isFinite(g.altitude)) {
      gps.push(entry(0x0005, 1, new Uint8Array([g.altitude < 0 ? 1 : 0])));
      gps.push(entry(0x0006, 5, rational([Math.round(Math.abs(g.altitude) * 100), 100])));
    }
  }
  // Two passes: sizes first, then real pointer offsets.
  const size0 = encodeIfd(ifd0, 8).length;
  const exifBase = 8 + size0;
  const sizeExif = encodeIfd(exif, exifBase).length;
  const gpsBase = exifBase + sizeExif;
  ifd0.find((e) => e.tag === 0x8769).data = u32be(exifBase);
  if (gps) ifd0.find((e) => e.tag === 0x8825).data = u32be(gpsBase);
  const parts = [new Uint8Array([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]), encodeIfd(ifd0, 8), encodeIfd(exif, exifBase)];
  if (gps) parts.push(encodeIfd(gps, gpsBase));
  const tiffLen = parts.reduce((s, p) => s + p.length, 0);
  const seg = new Uint8Array(4 + 6 + tiffLen);
  const v = new DataView(seg.buffer);
  v.setUint16(0, 0xffe1); v.setUint16(2, 2 + 6 + tiffLen);
  seg.set([0x45, 0x78, 0x69, 0x66, 0, 0], 4);
  let p = 10;
  for (const part of parts) { seg.set(part, p); p += part.length; }
  return seg;
}

/** Puts the EXIF segment right after the JPEG start, dropping the canvas's JFIF/EXIF segments. */
export function insertExif(jpeg, app1) {
  const v = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  let p = 2;
  while (p + 4 <= jpeg.length) {
    const m = v.getUint16(p);
    if (m !== 0xffe0 && m !== 0xffe1) break;
    p += 2 + v.getUint16(p + 2);
  }
  const out = new Uint8Array(2 + app1.length + (jpeg.length - p));
  out.set([0xff, 0xd8]); out.set(app1, 2); out.set(jpeg.subarray(p), 2 + app1.length);
  return out;
}
