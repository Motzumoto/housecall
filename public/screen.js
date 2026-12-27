// The PC's screens on a phone. All monitors sit side by side on one big surface that you look at through the stage.
// Fingers work as a trackpad, as direct touch, or as game controls. Two and three finger gestures are the same everywhere.
import { $, api, button, confirmBox, el, icon, sheet, toast } from './core.js';
import { choices } from './config.js';
import { makeLink, QUALITY } from './link.js';
import { makeGame } from './game.js';

const stage = $('stage'), plane = $('plane'), cur = $('cursor');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let on = false, mons = [], place = [], view = 0, scale = 1, ox = 0, oy = 0, secure = false, fill = false;
let mode = 'pad'; try { mode = localStorage.getItem('hands') || 'pad'; } catch { /* private mode */ }
const videos = Array.from({ length: 3 }, (_, i) => { const v = el('video'); v.muted = true; v.autoplay = true; v.playsInline = true; v.setAttribute('aria-label', `Monitor ${i + 1}`); v.disablePictureInPicture = true; plane.prepend(v); return v; });
const say = (text) => { $('pc-note').textContent = text; $('pc-note').hidden = !text; };

const link = makeLink({
  onVideo(i, stream) { if (videos[i]) { videos[i].srcObject = stream; videos[i].play().catch(() => {}); } },
  onState(st, more) {
    if (st === 'opening') say('Connecting to the screen');
    if (st === 'open') { say(''); showing(); }
    if (st === 'lost') say('Connection dropped. Reconnecting');
    if (st === 'trouble') say(more);
    if (st === 'taken') say('This screen was opened on another device. Tap to take it back.');
    if (st === 'silent') $('sound').setAttribute('aria-pressed', 'false');
    if (st === 'stats') $('stats').textContent = `${more.fps} fps · ${more.mbps.toFixed(1)} Mbps · ${more.rtt + more.buffer} ms${more.loss > .02 ? ` · ${Math.round(more.loss * 100)}% lost` : ''}`;
  },
  onEvent(m) {
    if (m.ev === 'monitors') {
      const was = JSON.stringify(mons); mons = m.all; lock(m.secure, m.locked);
      if (JSON.stringify(mons) !== was) { view = Math.min(view, mons.length - 1); arrange(); look(view, false); drawTabs(); }
      showing();
    }
    if (m.ev === 'desktop') lock(m.secure);
    if (m.ev === 'pointer') { const o = mons[m.s]; if (!o) return; if (m.on) { host.on = true; host.s = m.s; host.x = o.x + m.x + shape.hx; host.y = o.y + m.y + shape.hy; } else if (host.s === m.s) host.on = false; if (performance.now() - moved > 260) { pt.x = host.x; pt.y = host.y; } drawCursor(); }
    if (m.ev === 'shape') setShape(m);
    if (m.ev === 'trouble') say(m.text);
  },
});
let shut = false;
function lock(now, locked = shut) {
  shut = locked; $('locked').hidden = !now; $('wake').hidden = !locked;
  $('locked').firstChild.textContent = locked ? 'The PC is locked.' : 'Windows is asking for your okay.';
  if (secure === now) return;
  secure = now;
  const t = $('type'); t.type = now ? 'password' : 'text'; t.value = had = ''; t.placeholder = now ? 'Windows password or PIN' : 'Type here and it appears on the PC';
}

// ---------- the surface ----------
function bounds(list = place) { const x = Math.min(...list.map((p) => p.x)), y = Math.min(...list.map((p) => p.y)); return { x, y, w: Math.max(...list.map((p) => p.x + p.w)) - x, h: Math.max(...list.map((p) => p.y + p.h)) - y }; }
function arrange() {
  // held upright, "both" stacks the monitors so each is as wide as the phone
  const stack = view === 'all' && stage.clientHeight > stage.clientWidth && mons.length > 1; let y = 0;
  place = mons.map((m) => { const p = stack ? { x: 0, y, w: m.w, h: m.h } : { x: m.x, y: m.y, w: m.w, h: m.h }; y += m.h + 24; return p; });
  videos.forEach((v, i) => { const p = place[i]; v.hidden = !p; if (p) { v.style.left = `${p.x}px`; v.style.top = `${p.y}px`; v.style.width = `${p.w}px`; v.style.height = `${p.h}px`; } });
}
const target = () => (view === 'all' ? bounds() : place[view] || bounds());
const fitOf = (r) => Math.min(stage.clientWidth / r.w, stage.clientHeight / r.h), fillOf = (r) => Math.max(stage.clientWidth / r.w, stage.clientHeight / r.h);
let glide = 0;
function hold() {
  const all = bounds(), sw = stage.clientWidth, sh = stage.clientHeight;
  scale = clamp(scale, Math.min(fitOf(all), fitOf(target())), 6);
  const w = all.w * scale, h = all.h * scale;
  // the surface can be slid until its edge meets the middle third, so corners are never stuck under a thumb
  const lim = (o, s, size, st) => (size <= st ? (st - size) / 2 - s * scale : clamp(o, st - size - s * scale, -s * scale));
  ox = lim(ox, all.x, w, sw); oy = lim(oy, all.y, h, sh);
}
function paint() { plane.style.transform = `translate(${ox}px, ${oy}px) scale(${scale})`; drawCursor(); }
function look(v, smooth = true) {
  if (!mons.length) return;
  view = v; arrange(); drawTabs();
  const r = target(), s = fill ? fillOf(r) : fitOf(r), sw = stage.clientWidth, sh = stage.clientHeight;
  let x = (sw - r.w * s) / 2 - r.x * s, y = (sh - r.h * s) / 2 - r.y * s;
  if (fill) { const c = toPlane(pt.x, pt.y); if (c && c.i === view) { x = clamp(sw / 2 - c.x * s, sw - (r.x + r.w) * s, -r.x * s); y = clamp(sh / 2 - c.y * s, sh - (r.y + r.h) * s, -r.y * s); } }
  cancelAnimationFrame(glide);
  const a = { s: scale, x: ox, y: oy }, t0 = performance.now(), ms = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 260 : 0;
  const step = (t) => { const k = ms ? Math.min(1, (t - t0) / ms) : 1, e = 1 - (1 - k) ** 3; scale = a.s + (s - a.s) * e; ox = a.x + (x - a.x) * e; oy = a.y + (y - a.y) * e; paint(); if (k < 1) glide = requestAnimationFrame(step); else showing(); };
  ms ? glide = requestAnimationFrame(step) : step(t0);
}
function zoomAt(k, x, y) { const was = scale; scale = clamp(scale * k, Math.min(fitOf(bounds()), fitOf(target())), 6); ox = x - (x - ox) * (scale / was); oy = y - (y - oy) * (scale / was); hold(); paint(); showing(); }
// stream only the monitors that can be seen; one that slides out of view stops a moment later
let hide = 0;
function visible() { const sw = stage.clientWidth, sh = stage.clientHeight; return mons.map((m, i) => i).filter((i) => { const p = place[i]; return i < videos.length && p && ox + (p.x + p.w) * scale > 6 && ox + p.x * scale < sw - 6 && oy + (p.y + p.h) * scale > 6 && oy + p.y * scale < sh - 6; }); }
let streaming = [];
function showing() {
  if (!on || !link.open || !mons.length) return;
  const now = visible(), send = (l) => { streaming = l; link.show(l.map((i) => ({ s: i, monitor: mons[i].name, hz: mons[i].hz }))); };
  clearTimeout(hide);
  if (now.some((i) => !streaming.includes(i))) send([...new Set([...streaming, ...now])].filter((i) => i < mons.length).sort());
  else if (!streaming.every((i) => now.includes(i))) hide = setTimeout(() => send(visible()), 1200);
  else send(now);
}
// ---------- between the phone, the surface and the PC ----------
const inside = (x, y) => { const r = stage.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };
function toPc(cx, cy) {
  const s = inside(cx, cy), x = (s.x - ox) / scale, y = (s.y - oy) / scale; let best = null;
  place.forEach((p, i) => { const qx = clamp(x, p.x, p.x + p.w - 1), qy = clamp(y, p.y, p.y + p.h - 1), d = Math.hypot(qx - x, qy - y); if (!best || d < best.d) best = { d, x: Math.round(mons[i].x + qx - p.x), y: Math.round(mons[i].y + qy - p.y) }; });
  return best || { x: 0, y: 0 };
}
function toPlane(x, y) { const i = mons.findIndex((m) => x >= m.x - 1 && x <= m.x + m.w && y >= m.y - 1 && y <= m.y + m.h); return i < 0 ? null : { i, x: place[i].x + x - mons[i].x, y: place[i].y + y - mons[i].y }; }

// ---------- the pointer, drawn here so it moves the instant your finger does ----------
let shape = { w: 0, h: 0, hx: 0, hy: 0 }, host = { on: true, s: 0, x: 0, y: 0 }, moved = -1e9;
const pt = { x: 200, y: 200 };
function setShape(m) {
  const b = Uint8ClampedArray.from(atob(m.px), (c) => c.charCodeAt(0)); shape = m;
  cur.width = m.w; cur.height = m.h; cur.getContext('2d').putImageData(new ImageData(b, m.w, m.h), 0, 0); drawCursor();
}
function drawCursor() {
  const p = place.length && toPlane(pt.x, pt.y); cur.hidden = !p || !shape.w || !(host.on || performance.now() - moved < 260) || game.on;
  if (cur.hidden) return;
  const k = Math.max(scale, .62); // stays big enough to see when the whole desktop is small
  cur.style.transform = `translate(${ox + p.x * scale - shape.hx * k}px, ${oy + p.y * scale - shape.hy * k}px) scale(${k})`;
}
let queued = false;
function moveTo(x, y) {
  let best = null;
  for (const m of mons) { const qx = clamp(x, m.x, m.x + m.w - 1), qy = clamp(y, m.y, m.y + m.h - 1), d = Math.hypot(qx - x, qy - y); if (!best || d < best.d) best = { d, x: qx, y: qy }; }
  if (!best) return;
  pt.x = best.x; pt.y = best.y; moved = performance.now();
  if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; follow(); paint(); link.quick({ op: 'to', x: Math.round(pt.x), y: Math.round(pt.y) }); }); }
}
function follow() { // the view keeps the pointer comfortably inside when zoomed in
  const p = toPlane(pt.x, pt.y); if (!p) return;
  const sw = stage.clientWidth, sh = stage.clientHeight, mx = sw * .22, my = sh * .22, x = ox + p.x * scale, y = oy + p.y * scale, was = [ox, oy];
  if (x < mx) ox += mx - x; if (x > sw - mx) ox -= x - (sw - mx); if (y < my) oy += my - y; if (y > sh - my) oy -= y - (sh - my);
  hold(); if (was[0] !== ox || was[1] !== oy) { if (view !== 'all' && p.i !== view) { view = p.i; drawTabs(); } showing(); }
}
const at = () => link.put({ op: 'to', x: Math.round(pt.x), y: Math.round(pt.y) });
function click(b = 0) { at(); link.put({ op: 'down', b }); link.put({ op: 'up', b }); }
function jump(p) { pt.x = p.x; pt.y = p.y; moved = performance.now(); paint(); at(); }
const chord = (...vks) => link.put({ op: 'chord', vks });
function ring(x, y, kind) { const p = inside(x, y), n = el('i', `ring ${kind}`); n.style.left = `${p.x}px`; n.style.top = `${p.y}px`; stage.append(n); setTimeout(() => n.remove(), 500); }

// ---------- fingers ----------
const down = new Map(); let st = '', timer = 0, first = null, two = null, most = 0, tapped = { t: -1e9 }, dragging = false, wheel = { x: 0, y: 0 }, coast = 0, swiped = false;
const mid = () => { const p = [...down.values()], n = p.length; const x = p.reduce((a, q) => a + q.x, 0) / n, y = p.reduce((a, q) => a + q.y, 0) / n; return { x, y, d: n > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1 : 1 }; };
const drag = (yes) => { if (dragging === yes) return; dragging = yes; link.put({ op: yes ? 'down' : 'up', b: 0 }); stage.classList.toggle('dragging', yes); };
function roll(dx, dy) { wheel.y += dy * 3.2; wheel.x -= dx * 3.2; const y = Math.trunc(wheel.y), x = Math.trunc(wheel.x); if (x || y) { wheel.y -= y; wheel.x -= x; link.quick({ op: 'wheel', x, y }); } }
stage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button, .pad-zone')) return;
  e.preventDefault(); if (!mons.length || !link.open) { if (/Tap to take/.test($('pc-note').textContent)) link.start(); return; }
  if (link.audio.paused && link.audio.srcObject && !link.audio.muted) link.audio.play().catch(() => {});
  stage.setPointerCapture(e.pointerId); cancelAnimationFrame(coast);
  if (e.pointerType === 'mouse') { jump(toPc(e.clientX, e.clientY)); link.put({ op: 'down', b: e.button }); return; }
  if (game.on) return;
  down.set(e.pointerId, { x: e.clientX, y: e.clientY }); most = Math.max(most, down.size);
  clearTimeout(timer);
  if (down.size === 1) {
    most = 1; swiped = false; first = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    // a tap followed straight away by a second touch that moves is a drag, like on a laptop
    st = mode === 'pad' && e.timeStamp - tapped.t < 280 ? 'again' : 'tap';
    timer = setTimeout(() => { if (st === 'tap' || st === 'again') { st = 'held'; ring(first.x, first.y, 'hold'); navigator.vibrate?.(12); } }, 430);
  } else if (!dragging) { st = down.size === 2 ? 'two' : 'three'; two = { ...mid(), t: e.timeStamp }; wheel = { x: 0, y: 0 }; if (down.size === 2 && mode === 'touch') jump(toPc(two.x, two.y)); }
});
stage.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') { if (mons.length && !game.on) { const p = toPc(e.clientX, e.clientY); moveTo(p.x, p.y); } return; }
  const p = down.get(e.pointerId); if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y, before = down.size > 1 ? mid() : null, dt = Math.max(1, e.timeStamp - (p.t || e.timeStamp - 16));
  p.x = e.clientX; p.y = e.clientY; p.t = e.timeStamp;
  const far = Math.hypot(e.clientX - first.x, e.clientY - first.y);
  if (down.size === 1) {
    if (['tap', 'again', 'held'].includes(st) && far > (st === 'held' ? 5 : 8)) {
      clearTimeout(timer);
      if (st === 'tap') st = 'move'; else { if (mode === 'touch') jump(toPc(first.x, first.y)); else at(); st = 'move'; drag(true); }
    }
    if (st !== 'move') return;
    if (mode === 'pad') { // slow is precise, fast crosses the screen
      const v = Math.hypot(dx, dy) / dt, gain = Math.min(1 / scale, 2.6) * (0.75 + Math.min(v * .9, 1.9));
      moveTo(pt.x + dx * gain, pt.y + dy * gain);
    } else if (dragging) { const q = toPc(e.clientX, e.clientY); moveTo(q.x, q.y); } else { ox += dx; oy += dy; hold(); paint(); showing(); }
    return;
  }
  const m = mid();
  if (down.size === 2 && ['two', 'pinch', 'scroll'].includes(st)) {
    if (st === 'two') { if (Math.abs(m.d / two.d - 1) > .11) st = 'pinch'; else if (Math.hypot(m.x - two.x, m.y - two.y) > 8) { st = 'scroll'; if (mode === 'pad') at(); } }
    if (st === 'pinch') { ox += m.x - before.x; oy += m.y - before.y; const q = inside(m.x, m.y); zoomAt(m.d / before.d, q.x, q.y); }
    if (st === 'scroll') { roll(m.x - before.x, m.y - before.y); two.vx = (two.vx || 0) * .7 + (m.x - before.x) / dt * .3; two.vy = (two.vy || 0) * .7 + (m.y - before.y) / dt * .3; two.last = e.timeStamp; }
  }
  if (down.size >= 3 && st === 'three' && !swiped) {
    const sx = m.x - two.x, sy = m.y - two.y;
    if (Math.max(Math.abs(sx), Math.abs(sy)) > 46) { swiped = true; if (Math.abs(sx) > Math.abs(sy)) { if (most > 3) desk(sx < 0 ? 1 : -1); else nextView(sx < 0 ? 1 : -1); } else if (sy < 0) { chord(0x5B, 0x09); toast('Task view'); } else { chord(0x5B, 0x44); toast('Desktop'); } }
  }
});
function lift(e) {
  if (e.pointerType === 'mouse') { if (e.type === 'pointerup' && link.open) link.put({ op: 'up', b: e.button }); return; }
  if (!down.delete(e.pointerId)) return;
  clearTimeout(timer);
  if (e.type === 'pointercancel') { drag(false); st = ''; down.clear(); return; }
  if (down.size === 0 || st === 'tap' || st === 'again' || st === 'held') {
    if (st === 'tap' || st === 'again') {
      if (mode === 'touch') { // a quick second tap lands on the same spot, so Windows sees a double-click
        const again = e.timeStamp - tapped.t < 380 && Math.hypot(first.x - tapped.x, first.y - tapped.y) < 34; ring(first.x, first.y, 'tap');
        if (!again) jump(toPc(first.x, first.y)); click(); tapped = { t: again ? -1e9 : e.timeStamp, x: first.x, y: first.y };
      } else { click(); tapped = { t: e.timeStamp, x: first.x, y: first.y }; }
    } else if (st === 'held') { if (mode === 'touch') jump(toPc(first.x, first.y)); click(2); }
    drag(false);
  }
  if (down.size === 0) {
    if (st === 'two' && e.timeStamp - two.t < 320) { ring(two.x, two.y, 'hold'); click(2); }
    if (st === 'three' && most === 3 && !swiped && e.timeStamp - two.t < 380) typing(!$('typing').hidden);
    if (st === 'scroll' && e.timeStamp - (two.last || 0) < 60) { // keeps rolling after a flick
      let vx = two.vx || 0, vy = two.vy || 0, t0 = performance.now();
      const go = (t) => { const d = Math.min(40, t - t0); t0 = t; vx *= .996 ** d * .985; vy *= .996 ** d * .985; roll(vx * d, vy * d); if (Math.hypot(vx, vy) > .04 && on) coast = requestAnimationFrame(go); };
      if (Math.hypot(vx, vy) > .25) coast = requestAnimationFrame(go);
    }
    st = '';
  } else if (!['two', 'three', 'scroll'].includes(st)) st = 'done'; // fingers rarely lift together, so those three wait for the last one
}
stage.addEventListener('pointerup', lift); stage.addEventListener('pointercancel', lift);
stage.addEventListener('contextmenu', (e) => e.preventDefault());
stage.addEventListener('wheel', (e) => { e.preventDefault(); if (e.ctrlKey) { const p = inside(e.clientX, e.clientY); return zoomAt(Math.exp(-e.deltaY / 300), p.x, p.y); } link.quick({ op: 'wheel', y: Math.round(-e.deltaY), x: Math.round(e.deltaX) }); }, { passive: false });
for (const t of ['touchstart', 'touchmove', 'gesturestart']) stage.addEventListener(t, (e) => { if (e.cancelable && !e.target.closest('button')) e.preventDefault(); }, { passive: false }); // stops the phone's own page zoom

const desk = (d) => { chord(0x11, 0x5B, d > 0 ? 0x27 : 0x25); toast(d > 0 ? 'Next desktop' : 'Previous desktop'); };

// ---------- monitors ----------
const views = () => (mons.length > 1 ? [...mons.keys(), 'all'] : [0]);
function nextView(d) { const v = views(), i = v.indexOf(view); if (v.length < 2) return toast('This PC has one monitor.'); look(v[(i + d + v.length) % v.length]); toast(view === 'all' ? 'All monitors' : `Monitor ${view + 1}`); if (view !== 'all' && mode === 'pad') { const m = mons[view], p = toPlane(pt.x, pt.y); if (p?.i !== view) { pt.x = m.x + m.w / 2; pt.y = m.y + m.h / 2; jump(pt); } } }
function drawTabs() {
  $('mons').replaceChildren(...(mons.length > 1 ? views().map((v) => { const b = button('mon', v === 'all' ? 'Both' : String(v + 1), () => look(v)); if (v === 'all' && mons.length > 2) b.textContent = 'All'; b.setAttribute('aria-label', v === 'all' ? 'All monitors' : `Monitor ${v + 1}`); b.setAttribute('aria-pressed', v === view); return b; }) : []));
}

// ---------- keyboard ----------
const VK = { Ctrl: 0x11, Alt: 0x12, Shift: 0x10, Win: 0x5B, Esc: 0x1B, Tab: 0x09, Enter: 0x0D, Backspace: 0x08, Delete: 0x2E, '←': 0x25, '↑': 0x26, '→': 0x27, '↓': 0x28, Home: 0x24, End: 0x23, PgUp: 0x21, PgDn: 0x22, Insert: 0x2D, PrtSc: 0x2C };
const mods = new Set(), type = $('type'); let had = '';
const drawMods = () => { for (const b of $('keys').querySelectorAll('[data-mod]')) b.setAttribute('aria-pressed', mods.has(Number(b.dataset.mod))); };
function press(vk) { chord(...mods, vk); mods.clear(); drawMods(); }
for (const name of ['Ctrl', 'Alt', 'Shift', 'Win']) { const v = VK[name], b = button('key', name, () => { mods.has(v) ? mods.delete(v) : mods.add(v); drawMods(); }); b.dataset.mod = v; b.setAttribute('aria-pressed', 'false'); $('keys').append(b); }
for (const name of ['Esc', 'Tab', 'Enter', 'Backspace', 'Delete', '←', '↑', '↓', '→']) $('keys').append(button('key', name, () => press(VK[name])));
for (const [name, ...v] of [['Copy', 0x11, 0x43], ['Paste', 0x11, 0x56], ['Cut', 0x11, 0x58], ['Undo', 0x11, 0x5A], ['Select all', 0x11, 0x41], ['Save', 0x11, 0x53], ['Find', 0x11, 0x46], ['Switch window', 0x12, 0x09], ['Close window', 0x12, 0x73], ['Close tab', 0x11, 0x57], ['Start menu', 0x5B], ['Full screen', 0x7A], ['Task Manager', 0x11, 0x10, 0x1B], ['Screenshot', 0x5B, 0x10, 0x53]]) $('keys').append(button('key wide', name, () => chord(...v)));
for (const name of ['Home', 'End', 'PgUp', 'PgDn', 'Insert', 'PrtSc']) $('keys').append(button('key', name, () => press(VK[name])));
for (let i = 1; i < 13; i++) $('keys').append(button('key', `F${i}`, () => press(0x6F + i)));
// shortcuts you make yourself come first in the row
const kept = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast("This phone wouldn't save that.", true); } };
function vksOf(text) { // "ctrl+shift+s" to key codes, or null
  const names = Object.fromEntries(Object.entries(VK).map(([k, v]) => [k.toLowerCase(), v])); Object.assign(names, { control: 0x11, windows: 0x5B, escape: 0x1B, del: 0x2E, space: 0x20, up: 0x26, down: 0x28, left: 0x25, right: 0x27, plus: 0xBB, minus: 0xBD });
  const out = text.toLowerCase().split('+').map((x) => x.trim()).map((x) => names[x] || (/^f([1-9]|1\d|2[0-4])$/.test(x) ? 0x6F + Number(x.slice(1)) : /^[a-z0-9]$/.test(x) ? x.toUpperCase().charCodeAt(0) : 0));
  return out.length && out.length < 6 && out.every(Boolean) ? out : null;
}
function drawMine() { for (const b of $('keys').querySelectorAll('.mine')) b.remove(); $('keys').prepend(...kept('shortcuts').map((x) => button('key wide mine', x.name, () => chord(...x.vks)))); }
drawMine();
$('keys').addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault(); }); // keeps the phone keyboard up
type.addEventListener('input', (e) => {
  if (e.isComposing) return;
  // compare with what was already sent, so autocorrect and dictation come out right
  const a = [...had], b = [...type.value]; let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const added = b.slice(i).join('');
  if (mods.size && added.length === 1) { type.value = had; const c = added.toUpperCase().charCodeAt(0); if (/[A-Z0-9]/.test(added.toUpperCase())) press(c); return; }
  for (let n = a.length - i; n > 0; n--) chord(0x08);
  if (added) link.put({ op: 'text', text: added });
  had = type.value;
});
type.addEventListener('compositionend', () => type.dispatchEvent(new Event('input')));
type.addEventListener('keydown', (e) => {
  const v = { Enter: 0x0D, Escape: 0x1B, Tab: 0x09, ArrowUp: 0x26, ArrowDown: 0x28 }[e.key] || (e.key === 'Backspace' && !type.value ? 0x08 : 0);
  if (!v || e.isComposing) return;
  e.preventDefault(); e.stopPropagation(); press(v); if (v === 0x0D) type.value = had = '';
});
function typing(hidden) { $('typing').hidden = hidden; $('keyboard').setAttribute('aria-expanded', !hidden); if (!hidden) { type.value = had = ''; type.focus(); } else type.blur(); }
$('keyboard').onclick = () => typing(!$('typing').hidden);
// a real keyboard connected to the phone goes straight through
const CODES = { Backquote: 0xC0, Minus: 0xBD, Equal: 0xBB, BracketLeft: 0xDB, BracketRight: 0xDD, Backslash: 0xDC, Semicolon: 0xBA, Quote: 0xDE, Comma: 0xBC, Period: 0xBE, Slash: 0xBF, Space: 0x20, CapsLock: 0x14, ControlLeft: 0x11, ControlRight: 0x11, AltLeft: 0x12, AltRight: 0x12, ShiftLeft: 0x10, ShiftRight: 0x10, MetaLeft: 0x5B, MetaRight: 0x5B, ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28, Escape: 0x1B, PageUp: 0x21, PageDown: 0x22 };
const vkOf = (c) => CODES[c] || VK[c] || (/^Key[A-Z]$/.test(c) || /^Digit\d$/.test(c) ? c.charCodeAt(c.length - 1) : /^F\d+$/.test(c) ? 0x6F + Number(c.slice(1)) : /^Numpad\d$/.test(c) ? 0x60 + Number(c.slice(6)) : 0);
for (const kind of ['keydown', 'keyup']) addEventListener(kind, (e) => { if (!on || document.querySelector('dialog[open]') || /INPUT|TEXTAREA/.test(e.target.tagName)) return; const vk = vkOf(e.code); if (vk) { e.preventDefault(); e.stopPropagation(); link.put({ op: 'key', vk, down: kind === 'keydown' }); } }, true);
addEventListener('blur', () => { if (on) link.put({ op: 'release' }); });
$('wake').onclick = () => { chord(0x20); typing(false); };

// ---------- bars, sound, fit, modes ----------
const game = makeGame({ stage, link, onExit: () => setMode('pad') });
function setMode(m) { mode = m; if (m !== 'game') { try { localStorage.setItem('hands', m); } catch { /* private mode */ } } game.show(m === 'game'); $('hands').firstChild.textContent = { pad: 'Trackpad', touch: 'Touch', game: 'Game' }[m]; if (m === 'game') bars(false); drawCursor(); }
$('hands').onclick = () => {
  const help = { pad: [['Move', 'Slide one finger'], ['Click', 'Tap'], ['Drag', 'Tap, then slide. Or hold, then slide'], ['Right-click', 'Tap with two fingers, or hold and lift']], touch: [['Click', 'Tap the thing itself'], ['Drag', 'Hold, then slide'], ['Right-click', 'Hold and lift, or tap with two fingers'], ['Move the view', 'Slide one finger while zoomed in']], game: [['Controller', 'Thumbsticks and buttons on the glass. A Bluetooth controller works too'], ['Mouse and keys', 'Move with the left thumb, aim with the right']] };
  const every = [['Scroll', 'Slide two fingers'], ['Zoom', 'Pinch'], ['Switch monitor', 'Swipe three fingers left or right'], ['Task view', 'Swipe three fingers up'], ['Show desktop', 'Swipe three fingers down'], ['Switch desktop', 'Swipe four fingers left or right'], ['Keyboard', 'Tap with three fingers']];
  const list = el('div'), fillIn = () => list.replaceChildren(el('dl', 'guide', ...(mode === 'game' ? help.game : [...help[mode], ...every]).flatMap(([a, b]) => [el('dt', '', a), el('dd', '', b)])));
  fillIn();
  sheet('How your fingers work', choices('Finger mode', [['pad', 'Trackpad'], ['touch', 'Touch'], ['game', 'Game']], mode, (m) => { setMode(m); fillIn(); }), list);
};
function bars(show) { $('pc').classList.toggle('bare', !show); $('pc-back').hidden = show; if (!show) typing(true); requestAnimationFrame(relook); }
$('pc-hide').onclick = () => bars(false); $('pc-back').onclick = () => bars(true);
$('fit').onclick = () => { fill = !fill; $('fit').setAttribute('aria-pressed', fill); look(view); };
$('sound').onclick = () => { const a = link.audio, off = a.paused || a.muted; a.muted = !off; if (off) a.play().catch(() => toast("The phone wouldn't play sound. Tap again.", true)); $('sound').setAttribute('aria-pressed', off); };

// ---------- more ----------
const section = (title, ...kids) => el('section', '', el('h3', '', title), ...kids);
const tell = (e) => toast(e.message, true);
function moreSheet() {
  const box = sheet('PC controls'), wins = el('div', 'files'), apps = el('div', 'files'), find = el('input', 'field');
  const key = (text, vk) => button('quiet', text, () => chord(vk));
  async function drawWins() {
    try {
      const all = await link.ask({ op: 'windows' });
      wins.replaceChildren(...(all.length ? all.map((w) => {
        const b = button('file', '', async () => { try { await link.ask({ op: 'front', id: w.id }); box.close(); } catch (e) { tell(e); } }); b.append(icon('screen'), el('span', '', w.title), el('small', '', w.front ? 'In front' : w.small ? 'Minimized' : ''));
        const act = (how, text) => button('quiet', text, async () => { try { await link.ask(how === 'close' ? { op: 'close', id: w.id } : { op: 'snap', id: w.id, how }); if (how === 'close') m.close(); setTimeout(drawWins, 500); } catch (e) { tell(e); } });
        let m; return el('div', 'pair', b, button('icon', `Options for ${w.title}`, () => { m = sheet(w.title, el('div', 'actions', act('max', 'Maximize or restore'), act('min', 'Minimize'), ...(mons.length > 1 ? [act('move', 'Move to the other monitor')] : []), act('close', 'Close window'))); }, 'more'));
      }) : [el('p', 'none', secure ? 'Sign in to see the open windows.' : 'No windows are open.')]));
    } catch (e) { wins.replaceChildren(el('p', 'error', e.message)); }
  }
  const front = (text, ...v) => button('quiet', text, () => { chord(...v); setTimeout(drawWins, 700); });
  const pins = el('div', 'actions');
  async function openApp(a) { try { await api('/api/apps', 'POST', { id: a.id }); box.close(); toast(`Opening ${a.name}`); } catch (e) { tell(e); } }
  const drawPins = () => { const p = kept('pins'); pins.hidden = !p.length; pins.replaceChildren(...p.map((a) => button('quiet', a.name, () => openApp(a)))); };
  const mine = el('div', 'files'), sName = el('input', 'field'), sKeys = el('input', 'field');
  sName.placeholder = 'Name'; sName.setAttribute('aria-label', 'Shortcut name'); sName.maxLength = 24; sKeys.placeholder = 'Keys, like ctrl+shift+s'; sKeys.setAttribute('aria-label', 'Shortcut keys'); sKeys.autocapitalize = 'off'; sKeys.spellcheck = false;
  const drawShort = () => { drawMine(); mine.replaceChildren(...kept('shortcuts').map((x, i) => { const b = button('file', '', () => { chord(...x.vks); toast(`Pressed ${x.name}`); }); b.append(icon('keys'), el('span', '', x.name), el('small', '', x.keys)); return el('div', 'pair', b, button('icon', `Remove ${x.name}`, () => { keep('shortcuts', kept('shortcuts').filter((_, n) => n !== i)); drawShort(); }, 'x')); })); };
  const addShort = button('quiet', 'Add shortcut', () => { const vks = vksOf(sKeys.value); if (!vks) return toast('Write the keys with plus signs, like ctrl+shift+s.', true); const name = sName.value.trim() || sKeys.value.trim(); keep('shortcuts', [...kept('shortcuts'), { name, keys: sKeys.value.trim().toLowerCase(), vks }].slice(-20)); sName.value = sKeys.value = ''; drawShort(); });
  drawPins(); drawShort();
  let list = null;
  const drawApps = () => {
    const want = find.value.trim().toLowerCase(); if (!want) return apps.replaceChildren();
    const hits = (list || []).filter((a) => a.name.toLowerCase().includes(want)).slice(0, 12);
    apps.replaceChildren(...(hits.length ? hits.map((a) => { const b = button('file', '', () => openApp(a)), pinned = kept('pins').some((x) => x.id === a.id); b.append(icon('plus'), el('span', '', a.name)); return el('div', 'pair', b, button('quiet pin', pinned ? 'Unpin' : 'Pin', () => { keep('pins', pinned ? kept('pins').filter((x) => x.id !== a.id) : [...kept('pins'), { id: a.id, name: a.name }].slice(-12)); drawPins(); drawApps(); })); }) : [el('p', 'none', list ? 'No app has that name.' : 'Loading the app list')]));
  };
  find.type = 'search'; find.placeholder = 'App name'; find.setAttribute('aria-label', 'Find an app to open');
  api('/api/apps').then((r) => { list = r.apps; drawApps(); }, (e) => { if (!secure) tell(e); });
  find.oninput = drawApps;
  const clip = el('textarea', 'field'); clip.rows = 3; clip.setAttribute('aria-label', 'Clipboard text'); clip.placeholder = 'Text to swap with the PC';
  const power = (text, cmd, ask, yes) => button('danger', text, async () => { if (!await confirmBox(ask, yes)) return; try { await link.ask(cmd); toast(`${text} sent`); box.close(); } catch (e) { tell(e); } });
  const nap = el('div', 'actions'), wakeAt = (m) => new Date(Date.now() + m * 60_000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  for (const [t, m] of [['1 hour', 60], ['4 hours', 240], ['8 hours', 480], ['12 hours', 720]]) nap.append(button('quiet', t, async () => { if (!await confirmBox(`Put the PC to sleep and wake it at ${wakeAt(m)}? Claude pauses until then, and you can't reach the PC before that time.`, 'Sleep', 'main')) return; try { await link.ask({ op: 'sleep', minutes: m }); toast(`Sleeping until ${wakeAt(m)}`); box.close(); } catch (e) { tell(e); } }));
  const s = link.settings, stats = el('p', '', $('stats').textContent || 'No picture yet'), tick = setInterval(() => { if (!box.d.isConnected) return clearInterval(tick); stats.textContent = $('stats').textContent; }, 1000);
  const about = el('p', '', QUALITY[s.quality].about);
  box.inside.append(
    section('Picture', stats, choices('Picture quality', Object.entries(QUALITY).map(([k, q]) => [k, q.name]), s.quality, (v) => { link.set('quality', v); about.textContent = QUALITY[v].about; showing(); }), about, choices('Frames per second', [[30, '30 fps'], [60, '60 fps'], [120, '120 fps']], s.fps, (v) => { link.set('fps', v); showing(); }), ...(mons.some((m) => m.hz >= 100) ? [] : [el('p', '', '120 needs a 120 Hz monitor.')])),
    section('Open windows', wins),
    section('Window in front', el('div', 'actions', front('Left half', 0x5B, 0x25), front('Right half', 0x5B, 0x27), front('Maximize', 0x5B, 0x26), front('Smaller', 0x5B, 0x28), ...(mons.length > 1 ? [front('Other monitor', 0x5B, 0x10, 0x27)] : []), front('Close', 0x12, 0x73))),
    section('Desktops', el('div', 'actions', button('quiet', 'Previous', () => desk(-1)), button('quiet', 'Next', () => desk(1)), button('quiet', 'New', () => { chord(0x5B, 0x11, 0x44); toast('New desktop'); }), button('quiet', 'Remove this one', () => { chord(0x5B, 0x11, 0x73); toast('Desktop removed. Its windows moved over.'); }))),
    section('Open an app', pins, find, apps),
    section('Your shortcuts', mine, el('div', 'stack', sName, sKeys, addShort)),
    section('Sound', el('div', 'actions', key('Quieter', 0xAE), key('Louder', 0xAF), key('Mute the PC', 0xAD), key('Previous', 0xB1), key('Play or pause', 0xB3), key('Next', 0xB0))),
    section('Clipboard', clip, el('div', 'actions', button('quiet', 'Get from the PC', async () => { try { clip.value = await link.ask({ op: 'copyget' }); if (!clip.value) toast('The PC has no text copied.'); } catch (e) { tell(e); } }), button('quiet', 'Copy to the PC', async () => { try { await link.ask({ op: 'copyset', text: clip.value }); toast('Copied to the PC'); } catch (e) { tell(e); } }))),
    section('Sleep, then wake up by itself', nap),
    section('Power', el('div', 'actions',
      power('Lock', { op: 'lock' }, 'Lock the PC? You can sign back in from here.', 'Lock it'),
      power('Sign out', { op: 'power', what: 'signout' }, 'Sign out of Windows? Open programs close and unsaved work is lost. You can sign back in from here.', 'Sign out'),
      power('Restart', { op: 'power', what: 'restart' }, 'Restart the PC? Unsaved work is lost. Open Screen again in a minute or two to sign in.', 'Restart'),
      power('Shut down', { op: 'power', what: 'off' }, "Shut the PC down? This is the one thing you can't undo from your phone: someone has to press its power button, unless you have set up Wake-on-LAN in your router. Sleep with a wake-up time is safer.", 'Shut down'))));
  drawWins();
}
$('pc-more').onclick = moreSheet;

// ---------- on and off ----------
let sized = '';
function relook() { if (!on || !mons.length) return; const now = `${stage.clientWidth}x${stage.clientHeight}`; if (now === sized) return; const turned = sized && (Number(sized.split('x')[0]) > Number(sized.split('x')[1])) !== (stage.clientWidth > stage.clientHeight); sized = now; if (turned || view === 'all' || !$('typing').hidden || scale <= fitOf(target()) * 1.05) look(view, false); else { hold(); follow(); paint(); } showing(); }
new ResizeObserver(relook).observe(stage);
const flat = matchMedia('(orientation: landscape) and (max-height: 500px)'); // a phone on its side has no room for the bar
flat.addEventListener('change', () => { if (on && !game.on) bars(!flat.matches); });
document.addEventListener('visibilitychange', () => { if (!on) return; if (document.hidden) { link.put({ op: 'release' }); link.stop(); streaming = []; } else { streaming = []; link.start(); } });
export function showScreen() { if (on) return; on = true; sized = ''; streaming = []; setMode(mode === 'game' ? 'pad' : mode); bars(!flat.matches); link.start(); }
export function hideScreen() { if (!on) return; on = false; drag(false); down.clear(); st = ''; clearTimeout(timer); clearTimeout(hide); cancelAnimationFrame(coast); game.show(false); link.put({ op: 'release' }); link.stop(); streaming = []; }
