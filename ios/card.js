// The geotag card, drawn exactly like the Android app (StampRenderer, CampusMap, CampusPlace, StampText ports).
// Map data © OpenStreetMap contributors (ODbL), bundled in campus_map.bin; no internet needed.

// ---- JN Medical College & Hospital campus (same outline as the Android app) ----
export const CAMPUS_TITLE = 'JN Medical College & Hospital, Aligarh';
export const CAMPUS_ADDRESS = 'AMU, Medical Road, Aligarh, Uttar Pradesh 202002, India';
const OUTLINE = [
  [27.91625, 78.0839], [27.918, 78.0839], [27.918, 78.08538], [27.9225, 78.08622],
  [27.9186, 78.0921], [27.9174, 78.092], [27.91689, 78.08944], [27.91625, 78.0888],
];
const EDGE_TOLERANCE_M = 25;

export function onCampus(lat, lon) {
  const mx = 111320 * Math.cos((lat * Math.PI) / 180), my = 110574;
  const pts = OUTLINE.map(([a, o]) => [(o - lon) * mx, (a - lat) * my]);
  let inside = false, minD = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    if ((y1 > 0) !== (y2 > 0) && 0 < ((x2 - x1) * (0 - y1)) / (y2 - y1) + x1) inside = !inside;
    const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, (-x1 * dx - y1 * dy) / l2));
    minD = Math.min(minD, Math.hypot(x1 + t * dx, y1 + t * dy));
  }
  return inside || minD <= EDGE_TOLERANCE_M;
}

// ---- offline map ----
const GREEN = 0, CAMPUS = 1, LANDUSE = 2, WATER = 3, WATERWAY = 4, BUILDING = 5, RAIL = 6,
  ROAD_PATH = 7, ROAD_MINOR = 8, ROAD_TERTIARY = 9, ROAD_SECONDARY = 10, ROAD_MAJOR = 11;
let features = [], bbox = null;

export async function loadMap(url) {
  try {
    const buf = await (await fetch(url)).arrayBuffer();
    const v = new DataView(buf);
    if (String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)) !== 'GPM1') return;
    let p = 4;
    const box = [0, 1, 2, 3].map(() => { const x = v.getInt32(p); p += 4; return x; });
    const n = v.getInt32(p); p += 4;
    const varint = () => {
      let shift = 0, z = 0;
      for (;;) { const b = v.getUint8(p++); z |= (b & 0x7f) << shift; if (!(b & 0x80)) break; shift += 7; }
      return (z >>> 1) ^ -(z & 1);
    };
    const list = [];
    for (let i = 0; i < n; i++) {
      const cls = v.getUint8(p++), count = varint(), pts = new Int32Array(count * 2);
      let lat = 0, lon = 0, a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
      for (let k = 0; k < count; k++) {
        lat += varint(); lon += varint(); pts[2 * k] = lat; pts[2 * k + 1] = lon;
        a = Math.min(a, lat); c = Math.max(c, lat); b = Math.min(b, lon); d = Math.max(d, lon);
      }
      list.push({ cls, pts, minLat: a, minLon: b, maxLat: c, maxLon: d });
    }
    features = list; bbox = box;
  } catch (e) { /* no map: plain pin */ }
}

export function mapCovers(lat, lon) {
  if (!bbox) return false;
  const a = Math.round(lat * 1e6), o = Math.round(lon * 1e6), m = 1400;
  return a > bbox[0] + m && o > bbox[1] + m && a < bbox[2] - m && o < bbox[3] - m;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function drawMap(ctx, x, y, w, h, lat, lon, u) {
  const pxPerM = w / 320;
  const kx = 1e-6 * 111320 * Math.cos((lat * Math.PI) / 180) * pxPerM, ky = 1e-6 * 110574 * pxPerM;
  const lat0 = lat * 1e6, lon0 = lon * 1e6, cx = x + w / 2, cy = y + h / 2;
  const hl = h / 2 / ky + 50, ho = w / 2 / kx + 50;
  const vis = features.filter((f) => f.maxLat >= lat0 - hl && f.minLat <= lat0 + hl && f.maxLon >= lon0 - ho && f.minLon <= lon0 + ho);
  const s = w / 250;
  ctx.save();
  roundRect(ctx, x, y, w, h, 22 * u); ctx.clip();
  ctx.fillStyle = '#F2EFE9'; ctx.fillRect(x, y, w, h);
  const path = (f, close) => {
    ctx.beginPath();
    for (let i = 0; i < f.pts.length / 2; i++) {
      const px = cx + (f.pts[2 * i + 1] - lon0) * kx, py = cy - (f.pts[2 * i] - lat0) * ky;
      i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    if (close) ctx.closePath();
  };
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const fills = { [GREEN]: '#C8E6B0', [CAMPUS]: '#F5E9C6', [LANDUSE]: '#E6E2DC', [WATER]: '#AAD3DF' };
  for (const f of vis) {
    if (fills[f.cls]) { path(f, true); ctx.fillStyle = fills[f.cls]; ctx.fill(); }
    else if (f.cls === WATERWAY) { path(f, false); ctx.setLineDash([]); ctx.strokeStyle = '#AAD3DF'; ctx.lineWidth = 3 * s; ctx.stroke(); }
    else if (f.cls === BUILDING) { path(f, true); ctx.fillStyle = '#D9D0C9'; ctx.fill(); ctx.setLineDash([]); ctx.strokeStyle = '#BFB1A6'; ctx.lineWidth = 0.8 * s; ctx.stroke(); }
    else if (f.cls === RAIL) { path(f, false); ctx.setLineDash([6 * s, 4 * s]); ctx.strokeStyle = '#909090'; ctx.lineWidth = 3 * s; ctx.stroke(); }
  }
  ctx.setLineDash([3 * s, 2.5 * s]); ctx.strokeStyle = '#FA8072'; ctx.lineWidth = 1.8 * s;
  for (const f of vis) if (f.cls === ROAD_PATH) { path(f, false); ctx.stroke(); }
  ctx.setLineDash([]);
  const casing = { [ROAD_MINOR]: 8.5, [ROAD_TERTIARY]: 11, [ROAD_SECONDARY]: 13, [ROAD_MAJOR]: 15 };
  const fill = { [ROAD_MINOR]: [6.5, '#FFFFFF'], [ROAD_TERTIARY]: [9, '#FFFFFF'], [ROAD_SECONDARY]: [11, '#F7FABF'], [ROAD_MAJOR]: [13, '#FCD6A4'] };
  for (let c = ROAD_MINOR; c <= ROAD_MAJOR; c++) {
    ctx.strokeStyle = '#B5B0AA'; ctx.lineWidth = casing[c] * s;
    for (const f of vis) if (f.cls === c) { path(f, false); ctx.stroke(); }
  }
  for (let c = ROAD_MINOR; c <= ROAD_MAJOR; c++) {
    ctx.strokeStyle = fill[c][1]; ctx.lineWidth = fill[c][0] * s;
    for (const f of vis) if (f.cls === c) { path(f, false); ctx.stroke(); }
  }
  const text = '© OpenStreetMap';
  ctx.font = `${15 * s}px -apple-system, Roboto, Arial, sans-serif`;
  const tw = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.fillRect(x + w - tw - 16 * s, y + h - 21 * s, tw + 16 * s, 21 * s);
  ctx.fillStyle = '#333'; ctx.textBaseline = 'alphabetic'; ctx.fillText(text, x + w - tw - 11 * s, y + h - 6 * s);
  ctx.restore();
}

// ---- pins ----
const PIN_RED = '#E53935', PIN_DARK = '#9B1B17';
function teardrop(ctx, x, cy, r, tipY) {
  const angle = Math.acos(r / (tipY - cy));
  ctx.beginPath();
  ctx.arc(x, cy, r, Math.PI / 2 + angle, Math.PI / 2 - angle + 2 * Math.PI, false);
  ctx.lineTo(x, tipY); ctx.closePath();
}
function pinAt(ctx, x, tipY, r) {
  const cy = tipY - r * 2.2;
  teardrop(ctx, x, cy, r, tipY);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = r * 0.25; ctx.stroke();
  ctx.fillStyle = PIN_RED; ctx.fill();
  ctx.beginPath(); ctx.arc(x, cy, r * 0.4, 0, 2 * Math.PI); ctx.fillStyle = PIN_DARK; ctx.fill();
}
function markerTile(ctx, x, y, size, u, hasLocation) {
  roundRect(ctx, x, y, size, size, 22 * u); ctx.fillStyle = hasLocation ? '#F4F4F1' : '#E0E0E0'; ctx.fill();
  const cx = x + size / 2, r = size * 0.24, cy = y + size * 0.38, tipY = y + size * 0.84;
  ctx.beginPath(); ctx.ellipse(cx, tipY, r * 0.7, r * 0.16, 0, 0, 2 * Math.PI); ctx.fillStyle = 'rgba(0,0,0,0.27)'; ctx.fill();
  teardrop(ctx, cx, cy, r, tipY); ctx.fillStyle = hasLocation ? PIN_RED : '#9E9E9E'; ctx.fill();
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.4, 0, 2 * Math.PI); ctx.fillStyle = hasLocation ? PIN_DARK : '#616161'; ctx.fill();
  if (!hasLocation) {
    ctx.beginPath(); ctx.moveTo(x + 28 * u, y + size - 28 * u); ctx.lineTo(x + size - 28 * u, y + 28 * u);
    ctx.strokeStyle = PIN_RED; ctx.lineWidth = 8 * u; ctx.lineCap = 'round'; ctx.stroke();
  }
}

// ---- text ----
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n) => String(n).padStart(2, '0');

export function zoneLabel(ms) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (zone === 'Asia/Kolkata' || zone === 'Asia/Calcutta') return 'IST';
  const off = -new Date(ms).getTimezoneOffset(), a = Math.abs(off);
  return `GMT${off >= 0 ? '+' : '-'}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
}
export function dateTimeText(ms) {
  const d = new Date(ms), h = d.getHours() % 12 || 12;
  return `${DAYS[d.getDay()]}, ${p2(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}  ${p2(h)}:${p2(d.getMinutes())}:${p2(d.getSeconds())} ${d.getHours() < 12 ? 'AM' : 'PM'}  ${zoneLabel(ms)}`;
}
export function coordinatesText(lat, lon) {
  return `Lat ${Math.abs(lat).toFixed(6)}° ${lat >= 0 ? 'N' : 'S'}   Long ${Math.abs(lon).toFixed(6)}° ${lon >= 0 ? 'E' : 'W'}`;
}

function fitEllipsis(text, max, measure) {
  if (measure(text) <= max) return text;
  let t = text;
  while (t.length > 1 && measure(t + '…') > max) t = t.slice(0, -1);
  return t.trimEnd() + '…';
}
function wrap(text, max, lines, measure) {
  const words = text.trim().split(/\s+/).filter(Boolean), out = [];
  let cur = '', i = 0;
  while (i < words.length) {
    const cand = cur ? `${cur} ${words[i]}` : words[i];
    if (measure(cand) <= max) { cur = cand; i++; }
    else if (!cur) { cur = fitEllipsis(words[i], max, measure); i++; }
    else { out.push(cur); cur = ''; if (out.length === lines) break; }
  }
  if (cur) out.push(cur);
  if (i < words.length) {
    let t = [out[out.length - 1], ...words.slice(i)].join(' ');
    while (t.length > 1 && measure(t + '…') > max) t = t.slice(0, -1);
    out[out.length - 1] = t.trimEnd() + '…';
  }
  return out;
}

const FONT = '-apple-system, "Helvetica Neue", Roboto, Arial, sans-serif';
const TITLE = 52, ADDRESS = 36, BODY = 40, MARGIN = 24, PAD = 30, BADGE = 170, MAP = 250, GAP = 28;
const lh = (size, u) => size * 1.26 * u;

/**
 * Draws the card at the bottom of a width × height picture.
 * c = { title, address, coordinates (null = no fix), dateTime, lat, lon }
 */
export function drawCard(ctx, width, height, c) {
  const u = Math.min(width, height) / 1080;
  const showMap = c.lat != null && mapCovers(c.lat, c.lon);
  const badge = showMap ? MAP : BADGE;
  const textW = width - 2 * MARGIN * u - 2 * PAD * u - badge * u - GAP * u;
  const measure = (font) => (s) => { ctx.font = font; return ctx.measureText(s).width; };
  const tf = `bold ${TITLE * u}px ${FONT}`, af = `${ADDRESS * u}px ${FONT}`;
  const title = wrap(c.title, textW, 2, measure(tf));
  const address = c.address ? wrap(c.address, textW, 2, measure(af)) : [];
  const bm = measure(`bold ${BODY * u}px ${FONT}`);
  const widest = Math.max(bm(c.dateTime), c.coordinates ? bm(c.coordinates) : 0);
  const body = widest > textW ? (BODY * textW) / widest : BODY;
  let textH = title.length * lh(TITLE, u) + address.length * lh(ADDRESS, u) + lh(body, u) + 8 * u;
  if (c.coordinates) textH += lh(body, u);
  if (address.length) textH += 4 * u;
  const cardH = 2 * PAD * u + Math.max(badge * u, textH);
  const left = MARGIN * u, top = height - MARGIN * u - cardH;
  roundRect(ctx, left, top, width - 2 * MARGIN * u, cardH, 28 * u); ctx.fillStyle = 'rgba(0,0,0,0.72)'; ctx.fill();
  const bx = left + PAD * u, by = top + (cardH - badge * u) / 2;
  if (showMap) { drawMap(ctx, bx, by, badge * u, badge * u, c.lat, c.lon, u); pinAt(ctx, bx + (badge * u) / 2, by + (badge * u) / 2, badge * u * 0.085); }
  else markerTile(ctx, bx, by, badge * u, u, !!c.coordinates);
  const x = bx + badge * u + GAP * u;
  let y = top + PAD * u;
  ctx.textBaseline = 'middle';
  const line = (text, font, color, size) => { y += lh(size, u); ctx.font = font; ctx.fillStyle = color; ctx.fillText(text, x, y - lh(size, u) / 2); };
  title.forEach((t) => line(t, tf, '#FFFFFF', TITLE));
  if (address.length) { y += 4 * u; address.forEach((t) => line(t, af, '#F0F0F0', ADDRESS)); }
  y += 8 * u;
  const bf = `bold ${body * u}px ${FONT}`;
  if (c.coordinates) line(c.coordinates, bf, '#FFFFFF', body);
  line(c.dateTime, bf, '#FFFFFF', body);
}
