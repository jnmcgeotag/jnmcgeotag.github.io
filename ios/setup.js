// One-time "Who uses this phone" setup, same rules as the Android app (ui/StaffProfile.kt).
// Goes only with the Drive backup (GeoProof Devices sheet and the Drive description): never on the photo,
// never in EXIF, never in the file name.
import { ROLES, DESIGNATIONS, DEPARTMENT_GROUPS, PEOPLE } from './staff_data.js';

export const STAFF = 'Hospital staff';
export const ATTENDANT = 'Patient attendant';
const DEPARTMENTS = DEPARTMENT_GROUPS.flatMap((g) => g[1]);
const KEY = 'profile';

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
/** Optional remark (0.6.4 web, same as Android 0.6.6): one paragraph, at most 200 characters. */
export const cleanRemark = (s) => clean(s).slice(0, 200);
const valid = (s) => clean(s).length >= 2;
/** Indian mobile as 10 digits (accepts +91, 91 or 0 in front and spaces), or null. */
export function normalizeMobile(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d.length === 10 && d[0] >= '6' && d[0] <= '9' ? d : null;
}
/** Forgiving search: ignores Dr./Prof., spaces, dots and doubled letters (Naaz = Naz). */
const fold = (s) => s.toLowerCase().replace(/^\s*(dr|prof)\.?\s*/, '').replace(/[^\p{L}]/gu, '').replace(/(.)\1+/g, '$1');
export const forDepartment = (dept, role) => PEOPLE.filter((p) => p.department === dept && (!role || p.role === role));
const postOf = (p) => p.designation || (p.role === 'Doctor' ? 'Junior Resident (MS)' : p.role);

export function isComplete(s) {
  if (!s || ![STAFF, ATTENDANT].includes(s.type) || !valid(s.name)) return false;
  const mobileOk = normalizeMobile(s.mobile) != null || (s.type === STAFF && s.listed && !s.mobile);
  if (!mobileOk || (s.mobile2 && normalizeMobile(s.mobile2) == null)) return false;
  if (s.type === ATTENDANT) return valid(s.patientName);
  return ROLES.includes(s.role) && DEPARTMENTS.includes(s.department) && (s.role !== 'Doctor' || DESIGNATIONS.includes(s.designation));
}

/** One line for the info panel and the Drive description. */
export function summary(s) {
  const phones = [s.mobile, s.mobile2].filter(Boolean).join(' / ');
  if (s.type === ATTENDANT) {
    return [`${ATTENDANT}: ${s.name}`, phones, `patient: ${s.patientName}`, s.treatingDoctor && `doctor: ${s.treatingDoctor}`,
      s.ward && `ward/bed: ${s.ward}`, s.uhid && `UHID: ${s.uhid}`, s.remark && `remark: ${s.remark}`].filter(Boolean).join(', ');
  }
  return [s.name, s.designation ? `${s.role} (${s.designation})` : s.role, s.department,
    phones || (s.listed ? 'mobile on staff list' : ''), s.remark && `remark: ${s.remark}`].filter(Boolean).join(', ');
}

export function getProfile() {
  try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); return isComplete(s) ? s : null; } catch { return null; }
}

// ---------- screen ----------
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e[k] = v; else if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k);
  return e;
};
const ICON_STAFF = '<svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true"><path fill="currentColor" d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm-1 11h-4v4h-4v-4H6v-4h4V6h4v4h4z"/></svg>';
const ICON_FAMILY = '<svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true"><path fill="currentColor" d="M16 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM4 18v-6h2.5V9.5A2.5 2.5 0 0 1 9 7h0a2.5 2.5 0 0 1 2.5 2.5V12H13l1.5-2h3L19 12v6h-3v4h-4v-4h-1.5v4h-4v-4zM8 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/></svg>';

/** Shows the setup screen; calls onDone(profile) after Start. Existing answers are filled in when changing. */
export function openSetup(onDone, canClose = false) {
  const old = (() => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') || {}; } catch { return {}; } })();
  const s = {
    type: old.type || '', name: old.name || '', mobile: old.mobile || '', mobile2: old.mobile2 || '',
    role: old.role || '', designation: old.designation || '', department: old.department || '',
    patientName: old.patientName || '', treatingDoctor: old.treatingDoctor || '', ward: old.ward || '', uhid: old.uhid || '',
    listed: !!old.listed, remark: old.remark || '',
  };
  let showMobile2 = !!s.mobile2, ownNumber = s.listed && !!s.mobile;
  const root = document.getElementById('setup');
  root.hidden = false; document.body.classList.add('no-scroll');

  function draw() {
    const listed = s.listed ? PEOPLE.find((p) => p.name === s.name) : null;
    const people = s.type === STAFF && s.department && s.role ? forDepartment(s.department, s.role) : [];
    const text = (label, key, opts = {}) => h('label', { class: 'field' }, h('span', {}, label),
      h('input', { type: opts.type || 'text', inputmode: opts.inputmode, autocomplete: 'off', maxlength: opts.max || 40, value: s[key], placeholder: opts.placeholder,
        oninput: (e) => { s[key] = e.target.value; refreshStart(); } }));
    const chips = (list, key, onPick) => h('div', { class: 'chips' }, list.map((v) => h('button', {
      type: 'button', class: 'chip-opt' + (s[key] === v ? ' on' : ''), 'aria-pressed': String(s[key] === v),
      onclick: () => { s[key] = v; onPick?.(v); draw(); } }, v)));
    const mobiles = () => [
      text('Mobile number', 'mobile', { type: 'tel', inputmode: 'tel', max: 16, placeholder: '10-digit mobile' }),
      showMobile2
        ? [text('Second mobile number (optional)', 'mobile2', { type: 'tel', inputmode: 'tel', max: 16 }),
          h('button', { type: 'button', class: 'link-btn', onclick: () => { showMobile2 = false; s.mobile2 = ''; draw(); } }, 'Remove second number')]
        : h('button', { type: 'button', class: 'link-btn', onclick: () => { showMobile2 = true; draw(); } }, '+ Add another number'),
    ];

    const body = [
      h('div', { class: 'setup-head' }, h('img', { src: 'icon-180.png', alt: '', width: 56, height: 56 }),
        h('h1', {}, canClose ? 'Edit your details' : 'JNMC GEOTAG'),
        h('p', { class: 'muted' }, canClose ? 'Change anything below, then tap Save changes.' : 'One-time setup. This goes only to the hospital, never on the photos.')),
      h('h2', { class: 'iam' }, 'I am'),
      h('div', { class: 'types' }, [[STAFF, ICON_STAFF], [ATTENDANT, ICON_FAMILY]].map(([t, ico]) => {
        const b = h('button', { type: 'button', class: 'type-card' + (s.type === t ? ' on' : ''), 'aria-pressed': String(s.type === t),
          onclick: () => { if (s.type !== t) { s.type = t; if (t === ATTENDANT && s.listed) { s.listed = false; s.name = ''; } } draw(); } });
        b.innerHTML = ico; b.append(h('span', {}, t)); return b;
      })),
    ];

    if (s.type === STAFF) {
      const sel = h('select', { class: 'select', onchange: (e) => { s.department = e.target.value; if (s.listed) { s.listed = false; s.name = ''; } draw(); } },
        h('option', { value: '' }, 'Choose your department'),
        DEPARTMENT_GROUPS.map(([g, list]) => h('optgroup', { label: g }, list.map((d) => h('option', { value: d }, d)))));
      sel.value = s.department;
      body.push(h('h3', {}, 'Department'), sel);
      if (s.department) {
        body.push(h('h3', {}, 'Role'), chips(ROLES, 'role', () => { if (s.listed) { s.listed = false; s.name = ''; } }));
      }
      if (s.department && s.role) {
        if (listed) {
          body.push(h('div', { class: 'you' }, h('div', {}, h('b', {}, listed.name), h('div', { class: 'muted' }, `${postOf(listed)}, ${listed.department}`),
            h('div', { class: 'ok' }, '✓ On the hospital staff list')),
          h('button', { type: 'button', class: 'link-btn', onclick: () => { s.listed = false; s.name = ''; s.designation = ''; draw(); } }, 'Not you? Change')));
        } else if (people.length) {
          body.push(h('button', { type: 'button', class: 'find', onclick: () => pick(people) }, `🔍 Find your name (${people.length} names)`),
            h('p', { class: 'muted center' }, 'Not on the list? Type your details below.'));
        }
        if (s.role === 'Doctor' && !(listed && listed.designation)) body.push(h('h3', {}, 'Designation'), chips(DESIGNATIONS, 'designation'));
        if (!listed) body.push(text('Full name', 'name'));
        if (listed && !ownNumber) {
          body.push(h('p', { class: 'note' }, 'Your number is already on the hospital list. Nothing to type.'),
            h('button', { type: 'button', class: 'link-btn', onclick: () => { ownNumber = true; draw(); } }, 'Use a different number'));
        } else body.push(mobiles());
      }
    } else if (s.type === ATTENDANT) {
      body.push(text('Your name (attendant)', 'name'), mobiles(), h('h3', {}, 'Patient'), text("Patient's name", 'patientName'),
        text('Treating doctor (optional)', 'treatingDoctor'), text('Ward / bed number (optional)', 'ward'), text('UHID (optional)', 'uhid'));
    }

    if (s.type) {
      const area = h('textarea', { maxlength: 200, rows: 3, placeholder: s.type === ATTENDANT ? 'e.g. patient moved to Ward 7, Bed 3' : 'Anything the hospital should know',
        oninput: (e) => { s.remark = e.target.value; count.textContent = `${s.remark.length}/200`; } });
      area.value = s.remark;
      const count = h('span', { class: 'count' }, `${s.remark.length}/200`);
      body.push(h('label', { class: 'field' }, h('span', {}, 'Remark (optional)'), area, count));
    }
    const start = h('button', { type: 'button', class: 'start', id: 'setupStart', onclick: finish }, canClose ? 'Save changes' : 'Start');
    body.push(start, canClose ? h('button', { type: 'button', class: 'link-btn', onclick: close }, 'Cancel') : null);
    root.replaceChildren(h('div', { class: 'setup-inner' }, body));
    refreshStart();
  }

  function result() {
    const r = { ...s, name: clean(s.name), patientName: clean(s.patientName), treatingDoctor: clean(s.treatingDoctor), ward: clean(s.ward), uhid: clean(s.uhid), remark: cleanRemark(s.remark) };
    const listed = r.listed ? PEOPLE.find((p) => p.name === r.name) : null;
    r.mobile = r.listed && !ownNumber ? '' : normalizeMobile(r.mobile) ?? r.mobile;
    r.mobile2 = showMobile2 && r.mobile2 ? normalizeMobile(r.mobile2) ?? r.mobile2 : '';
    if (r.type === ATTENDANT) Object.assign(r, { role: '', designation: '', department: '', listed: false });
    else {
      Object.assign(r, { patientName: '', treatingDoctor: '', ward: '', uhid: '' });
      if (r.role !== 'Doctor') r.designation = '';
      if (listed?.designation && r.role === 'Doctor') r.designation = listed.designation;
    }
    return r;
  }
  function refreshStart() { const b = document.getElementById('setupStart'); if (b) b.disabled = !isComplete(result()); }
  function finish() {
    const r = result(); if (!isComplete(r)) return;
    localStorage.setItem(KEY, JSON.stringify(r)); close(); onDone(r);
  }
  function close() { root.hidden = true; root.replaceChildren(); document.body.classList.remove('no-scroll'); }

  function pick(people) {
    const dlg = h('div', { class: 'picker' });
    const list = h('div', { class: 'picker-list' });
    const input = h('input', { type: 'search', placeholder: 'Type part of your name', autocomplete: 'off', oninput: () => fill(input.value) });
    function fill(q) {
      const f = fold(q);
      list.replaceChildren(...people.filter((p) => !f || fold(p.name).includes(f)).map((p) => h('button', { type: 'button', class: 'person',
        onclick: () => {
          Object.assign(s, { listed: true, name: p.name, role: p.role, department: p.department, designation: p.designation });
          ownNumber = false; dlg.remove(); draw();
        } }, h('b', {}, p.name), h('span', { class: 'muted' }, postOf(p)))));
    }
    dlg.append(h('div', { class: 'picker-bar' }, h('b', {}, 'Find your name'), h('button', { type: 'button', class: 'link-btn', onclick: () => dlg.remove() }, 'Close')), input, list);
    root.append(dlg); fill(''); input.focus();
  }

  draw();
}
