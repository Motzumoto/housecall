// Shared bits: elements, icons, requests, sheets and swipes.
export const $ = (id) => document.getElementById(id);
export const still = matchMedia('(prefers-reduced-motion: reduce)');
export const touch = matchMedia('(hover: none)');
export function el(tag, cls, ...kids) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...kids.filter((k) => k !== null && k !== undefined));
  return n;
}
const NS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs, parent) {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  parent?.append(n);
  return n;
}
const ICONS = {
  stop: 'M8 8h8v8H8z', menu: 'M4 7h16M4 12h16M4 17h10', x: 'M6 6l12 12M18 6 6 18', bin: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', plus: 'M12 5v14M5 12h14', folder: 'M3 6h6l2 2h10v11H3z', file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  screen: 'M3 5h18v12H3zM9 21h6M12 17v4',
  share: 'M12 15V4M8 8l4-4 4 4M7 11H5v9h14v-9h-2', save: 'M12 4v11m-4-4 4 4 4-4M5 20h14', copy: 'M8 8h11v12H8zM5 16V4h11', reply: 'm9 6-5 5 5 5M4 11h10a6 6 0 0 1 6 6v2', select: 'M9 4h6M9 20h6M12 4v16', dials: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 5h4v4h-4zM6 15h4v4H6z', keys: 'M3 7h18v11H3zM7 11h.01M11 11h.01M15 11h.01M8 15h8', more: 'M5 12h.01M12 12h.01M19 12h.01', down: 'm7 10 5 5 5-5', up: 'M12 19V5m-6 6 6-6 6 6', swap: 'M4 8h13l-3-3M20 16H7l3 3', fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
};
export function icon(name) { const v = s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }); s('path', { d: ICONS[name] }, v); return v; }
export function button(cls, text, onclick, iconName) {
  const b = el('button', cls, iconName ? icon(iconName) : null, iconName && cls.includes('icon') ? null : text);
  b.type = 'button'; b.onclick = onclick;
  if (iconName && cls.includes('icon')) b.setAttribute('aria-label', text);
  return b;
}
export const size = (n) => (n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} KB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(1)} GB`);
export const fileUrl = (path, view) => `/api/file?path=${encodeURIComponent(path)}${view ? '&view' : ''}`;
export const isPicture = (name) => /\.(png|jpe?g|gif|webp)$/i.test(name);

let onSignedOut = () => {};
export const whenSignedOut = (f) => { onSignedOut = f; };
export async function api(path, method = 'GET', data) {
  let r;
  try { r = await fetch(path, { method, headers: data ? { 'Content-Type': 'application/json' } : {}, body: data && JSON.stringify(data) }); } catch { throw new Error("Can't reach the PC. Check the VPN and try again."); }
  const out = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') { onSignedOut(); throw new Error('Sign in again.'); }
  if (!r.ok) throw new Error(out.error || 'Something went wrong.');
  return out;
}

/** Sends one file to the PC. onstep hears how far it is, done gives what the PC saved. */
export function sendFile(file, onstep, to) {
  const xhr = new XMLHttpRequest(), done = new Promise((yes, no) => {
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onstep(e.loaded < e.total ? `${Math.floor(e.loaded / e.total * 100)}%` : 'Saving'); };
    xhr.onload = () => { let r = {}; try { r = JSON.parse(xhr.responseText); } catch { /* handled below */ } if (xhr.status === 200) yes(r); else no(new Error(r.error || "Didn't upload")); };
    xhr.onerror = () => no(new Error("Didn't upload"));
  });
  xhr.open('POST', `/api/upload?name=${encodeURIComponent(file.name)}${to ? `&to=${encodeURIComponent(to)}` : ''}`); xhr.setRequestHeader('Content-Type', 'application/octet-stream'); xhr.send(file);
  return { done, stop: () => xhr.abort() };
}

/** Puts text on the clipboard. Says whether it worked. */
export async function copy(text) {
  // plain http pages have no clipboard API, so fall back to selecting and copying
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const t = el('textarea', 'copybox'); t.value = text; t.readOnly = true; document.body.append(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok;
  }
}

// ---------- sheets ----------
export function sheet(title, ...body) {
  const d = el('dialog', 'sheet'), top = el('div', 'sheet-top', el('h2', '', title), button('icon', 'Close', () => d.close(), 'x'));
  const inside = el('div', 'sheet-in', ...body);
  d.append(top, inside); document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  swipe(top, { axis: 'y', move: (dy) => { d.style.transform = `translateY(${Math.max(0, dy)}px)`; }, end: (dy, v) => { d.style.transform = ''; if (dy > 110 || v > .6) d.close(); } });
  d.showModal();
  return { d, inside, title: (t) => { top.firstChild.textContent = t; }, close: () => d.close() };
}
export function confirmBox(text, yes, kind = 'danger') {
  return new Promise((done) => {
    const d = el('dialog', 'ask', el('p', '', text)), no = button('quiet', 'Cancel', () => d.close());
    d.append(el('div', '', no, button(kind, yes, () => { d.returnValue = 'yes'; d.close('yes'); })));
    d.addEventListener('close', () => { d.remove(); done(d.returnValue === 'yes'); });
    document.body.append(d); d.showModal(); no.focus();
  });
}
let toastTimer = 0;
export function toast(text, bad) {
  const t = $('toast'); t.textContent = text; t.className = bad ? 'bad' : ''; t.hidden = false;
  if (t.showPopover) { try { t.hidePopover(); } catch { /* not open */ } t.showPopover(); } // above open sheets
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3800);
}

// ---------- swipes ----------
// Follows one finger along one axis. start() can refuse; end() gets the distance and speed in px per ms.
export function swipe(node, { axis = 'x', start = () => true, move, end }) {
  let id = null, x0 = 0, y0 = 0, on = false, last = 0, lastT = 0, speed = 0;
  node.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || id !== null || !e.isPrimary) return;
    id = e.pointerId; x0 = e.clientX; y0 = e.clientY; on = false; last = 0; speed = 0;
  });
  node.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - x0, dy = e.clientY - y0, along = axis === 'x' ? dx : dy, across = axis === 'x' ? dy : dx;
    if (!on) {
      if (Math.abs(across) > 12 && Math.abs(across) > Math.abs(along)) { id = null; return; }
      if (Math.abs(along) < 12 || Math.abs(along) < Math.abs(across) * 1.4) return;
      if (!start(along, e)) { id = null; return; }
      on = true; lastT = e.timeStamp; last = along;
      try { node.setPointerCapture(id); } catch { /* finger already up */ }
    }
    if (e.timeStamp > lastT) { speed = (along - last) / (e.timeStamp - lastT); last = along; lastT = e.timeStamp; }
    move(along);
  });
  const stop = (e) => {
    if (e.pointerId !== id) return;
    id = null; if (!on) return; on = false;
    const quiet = (c) => { c.stopPropagation(); c.preventDefault(); }; // the lift is not a tap
    node.addEventListener('click', quiet, { capture: true, once: true }); setTimeout(() => node.removeEventListener('click', quiet, { capture: true }), 60);
    end(e.type === 'pointercancel' ? 0 : axis === 'x' ? e.clientX - x0 : e.clientY - y0, e.type === 'pointercancel' ? 0 : speed);
  };
  node.addEventListener('pointerup', stop); node.addEventListener('pointercancel', stop);
}
