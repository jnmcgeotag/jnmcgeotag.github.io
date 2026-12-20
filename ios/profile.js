// Profile for the iPhone web app (owner request 20 Dec 2026), same as Android 0.6.6: who uses this phone, their
// optional photo, contact number and, for an attendant, the patient's details, plus an optional remark, with
// "Edit details" (the setup form). Stays on this iPhone and goes only with the silent backup (Drive description,
// Devices sheet); never on the photo, in EXIF or in the file name. The profile photo never leaves the phone.
import { getProfile, openSetup, ATTENDANT } from './setup.js';

const PHOTO_KEY = 'profilePhoto';

const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e[k] = v; else if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k);
  return e;
};

/** "9876500000" → "+91 98765 00000". */
export const prettyMobile = (m) => (m && m.length === 10 ? `+91 ${m.slice(0, 5)} ${m.slice(5)}` : m || '');
/** "Ayesha Khan" → "AK". */
export function initials(name) {
  const w = String(name || '').split(/\s+/).filter((x) => x && /\p{L}/u.test(x[0]));
  return ((w[0]?.[0] || '') + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase() || '?';
}

export const profilePhoto = () => localStorage.getItem(PHOTO_KEY);

/** Draws a round avatar (photo, else initials) into el. */
export function paintAvatar(el) {
  const p = getProfile(), photo = profilePhoto();
  el.replaceChildren();
  if (photo) el.append(h('img', { src: photo, alt: '' }));
  else el.append(h('span', {}, p ? initials(p.name) : '?'));
}

/** Small square JPEG of the chosen picture (keeps localStorage small). */
async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height), size = 320;
  const c = document.createElement('canvas'); c.width = c.height = size;
  c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
  bmp.close?.();
  return c.toDataURL('image/jpeg', 0.82);
}

/** Opens the full-screen profile; onChanged() after any change (details or photo). */
export function openProfile(onChanged = () => {}) {
  const root = document.getElementById('profile');
  root.hidden = false; document.body.classList.add('no-scroll');
  requestAnimationFrame(() => root.classList.add('open'));
  const close = () => {
    root.classList.remove('open');
    setTimeout(() => { root.hidden = true; root.replaceChildren(); document.body.classList.remove('no-scroll'); }, 220);
  };

  function draw() {
    const s = getProfile();
    const avatar = h('div', { class: 'pf-avatar' });
    paintAvatar(avatar);
    const pickPhoto = h('input', { type: 'file', accept: 'image/*', capture: 'user', hidden: true,
      onchange: async (e) => {
        const f = e.target.files[0]; if (!f) return;
        try { localStorage.setItem(PHOTO_KEY, await shrink(f)); onChanged(); draw(); } catch { /* photo not usable: keep the old one */ }
      } });
    const item = (label, value, missing) => h('div', { class: 'pf-item' }, h('span', {}, label), h('b', { class: missing ? 'missing' : '' }, value));
    const section = (title, ...items) => [h('h3', { class: 'pf-sec' }, title), h('div', { class: 'pf-card' }, items)];
    const sub = !s ? '' : s.type === ATTENDANT ? `Attendant of ${s.patientName}` : [s.designation || s.role, s.department].filter(Boolean).join(' · ');

    const body = [
      h('div', { class: 'pf-bar' }, h('button', { type: 'button', class: 'pf-back', 'aria-label': 'Back', onclick: close }, '‹'), h('h2', {}, 'Profile')),
      h('div', { class: 'pf-head' },
        h('button', { type: 'button', class: 'pf-photo', 'aria-label': 'Change your photo', onclick: () => pickPhoto.click() }, avatar, h('span', { class: 'pf-cam' }, '📷')),
        pickPhoto,
        h('h1', {}, s ? s.name : 'Not set up yet'),
        sub ? h('p', { class: 'muted' }, sub) : null,
        s ? h('div', { class: 'pf-pills' }, h('span', { class: 'pf-pill' }, s.type), s.listed ? h('span', { class: 'pf-pill' }, '✓ On staff list') : null) : null),
    ];
    if (s) {
      body.push(section('Contact',
        item('Mobile', s.mobile ? prettyMobile(s.mobile) : s.listed ? 'On the hospital staff list' : '—'),
        s.mobile2 ? item('Second mobile', prettyMobile(s.mobile2)) : null));
      if (s.type === ATTENDANT) {
        body.push(section('Patient', item("Patient's name", s.patientName),
          item('Ward / bed', s.ward || 'Not given', !s.ward), item('Treating doctor', s.treatingDoctor || 'Not given', !s.treatingDoctor),
          item('UHID', s.uhid || 'Not given', !s.uhid)));
      } else {
        body.push(section('Work', item('Department', s.department), item('Role', s.role), s.designation ? item('Designation', s.designation) : null));
      }
      body.push(section('Remark', h('p', { class: s.remark ? 'pf-remark' : 'pf-remark missing' },
        s.remark || 'No remark. Tap Edit details to add one (for example a new bed number).')));
    }
    body.push(
      h('button', { type: 'button', class: 'start', onclick: () => openSetup(() => { onChanged(); draw(); }, true) }, s ? '✎  Edit details' : 'Set up'),
      h('p', { class: 'muted pf-note' }, 'Used only so the hospital knows who sent each photo and how to reach you. Never printed on photos.'));
    root.replaceChildren(h('div', { class: 'setup-inner' }, body));
  }
  draw();
}
