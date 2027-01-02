// Pictures named in a chat, shown under the paragraph that names them, and the full screen view of any picture.
import { $, button, el, fileUrl, icon, toast } from './core.js';
import { findPictures, whole } from './pics.js';

const MOST = 25e6; // a phone shouldn't pull more than this by itself
const kept = new Map(); // url -> promise of { file, src }, so a redraw or a share never fetches twice

async function fetchOnce(url, name) {
  const r = await fetch(url), type = r.headers.get('content-type') || '';
  if (!r.ok || !type.startsWith('image/') || Number(r.headers.get('content-length')) > MOST) { r.body?.cancel(); throw new Error('no picture'); }
  return new File([await r.blob()], /\.(png|jpe?g|gif|webp)$/i.test(name) ? name : `${name}.${type.slice(6)}`, { type });
}
function get({ url, name }) {
  if (!kept.has(url)) {
    const p = (async () => {
      let file = await fetchOnce(url, name);
      if (!whole(new Uint8Array(await file.arrayBuffer()))) { // still being written. Some JPEGs carry extra at the end, so one that has stopped growing counts
        const was = file.type === 'image/jpeg' && file.size;
        if (was) { await new Promise((r) => setTimeout(r, 1500)); file = await fetchOnce(url, name); }
        if (file.size !== was) throw new Error('still being written');
      }
      return { file, src: URL.createObjectURL(file) };
    })();
    p.catch(() => kept.delete(url)); kept.set(url, p);
  }
  return kept.get(url);
}
/** For the next chat: lets go of this one's pictures. */
export function forget() {
  for (const p of kept.values()) p.then((x) => URL.revokeObjectURL(x.src), () => {});
  kept.clear(); failed.clear(); near?.disconnect();
}

// ---------- in the chat ----------
// A size change must not move what is being read: keep to the end while following, and hold the place when it happens above.
function steady(node, change) {
  const s = $('scroll'), top = s.scrollTop, tall = s.scrollHeight, low = tall - top - s.clientHeight < 60, above = node.getBoundingClientRect().bottom <= s.getBoundingClientRect().top;
  change();
  if (low) s.scrollTop = s.scrollHeight; else if (above) s.scrollTop = top + s.scrollHeight - tall;
}
const failed = new Set();
async function load(b, tries = 0) {
  try {
    const { src } = await get(b.pic), img = new Image(); img.alt = b.pic.name; img.src = src; await img.decode();
    img.width = img.naturalWidth; img.height = img.naturalHeight;
    if (b.isConnected) steady(b, () => { b.hidden = false; b.classList.remove('waiting'); b.replaceChildren(img); });
  } catch {
    if (!b.isConnected) return;
    if (tries < 2) return void setTimeout(load, [2000, 6000][tries], b, tries + 1);
    failed.add(b); steady(b, () => { b.hidden = true; });
  }
}
/** A file named before it was written gets another look when the reply is done. */
export function again() { for (const b of failed) if (b.isConnected) load(b, 2); failed.clear(); }
let near = null;
function shot(path) {
  const b = button('shot waiting', '', () => open(b, '.shot:not([hidden], .waiting)', b.closest('.it, .me')));
  b.pic = { url: fileUrl(path, true), name: path.split(/[\\/]/).pop() }; b.setAttribute('aria-label', `Picture ${b.pic.name}`);
  near ??= new IntersectionObserver((all) => { for (const e of all) if (e.isIntersecting) { near.unobserve(e.target); load(e.target); } }, { root: $('scroll'), rootMargin: '600px 0px' });
  near.observe(b);
  return b;
}
// The same element comes back after a redraw, so a reply still being written never loads its pictures again.
function shots(node, paths, seen) {
  node.shots ??= new Map();
  const list = paths.filter((p) => !seen.has(p) && seen.size < 12 && seen.add(p));
  return list.length ? el('div', 'shots', ...list.map((p) => { if (!node.shots.has(p)) node.shots.set(p, shot(p)); return node.shots.get(p); })) : null;
}
// the words of one block, without links, code blocks or the lists inside it
const words = (n) => [...n.childNodes].map((x) => (x.nodeType === 3 ? x.data : /^(A|UL|OL|PRE)$/.test(x.nodeName) ? '\n' : x.nodeName === 'BR' ? '\n' : x.nodeName === 'CODE' ? `\n${x.textContent}\n` : words(x))).join('');
/** A reply: call after its markdown is in place. */
export function picturesIn(node) {
  const seen = new Set();
  for (const block of node.querySelectorAll('p, li, h2, h3, h4, .table')) {
    const text = block.matches('.table') ? [...block.querySelectorAll('th, td')].map(words).join('\n') : words(block), found = shots(node, findPictures(text), seen);
    if (!found) continue;
    if (block.matches('li')) block.insertBefore(found, block.querySelector(':scope > ul, :scope > ol')); else block.after(found);
  }
  node.classList.toggle('has-shots', seen.size > 0);
}
/** Your own message: plain text, paragraph by paragraph. */
export function sayWithPictures(node, text) {
  const allowed = new Set(findPictures(text)), seen = new Set(); let after = false;
  for (const [i, part] of text.split(/(\n[ \t]*\n\s*)/).entries()) {
    if (i % 2) { if (!after) node.append(part); continue; }
    node.append(part);
    const found = shots(node, findPictures(part).filter((p) => allowed.has(p)), seen);
    after = Boolean(found); if (found) node.append(found);
  }
  node.classList.toggle('has-shots', seen.size > 0);
}

// ---------- full screen ----------
/** Opens the picture of one button, with the others of its message beside it. */
export function open(from, pick, within) {
  const all = [...within.querySelectorAll(pick)];
  view(all.map((b) => b.pic), Math.max(0, all.indexOf(from)));
}
export function view(list, at = 0) {
  document.activeElement?.blur(); // puts the keyboard away
  const slides = list.map((p) => { const img = el('img'); img.alt = p.name; img.draggable = false; return el('div', 'slide', img); });
  const track = el('div', 'track', ...slides), stage = el('div', 'stage', track), count = el('span'), share = button('icon', 'Share or save', () => send(), 'share');
  const d = el('dialog', 'viewer', stage, el('div', 'viewer-top', button('icon', 'Close', () => d.close(), 'x'), count, share));
  d.setAttribute('aria-label', 'Picture');
  let z = 1, x = 0, y = 0, ready = null;
  const img = () => slides[at].firstChild, shares = () => Boolean(ready && navigator.canShare?.({ files: [ready.file] }));
  function place() {
    const i = img(), mx = Math.max(0, (i.offsetWidth * z - stage.clientWidth) / 2), my = Math.max(0, (i.offsetHeight * z - stage.clientHeight) / 2);
    x = Math.max(-mx, Math.min(mx, x)); y = Math.max(-my, Math.min(my, y));
    i.style.transform = z === 1 ? '' : `translate(${x}px, ${y}px) scale(${z})`;
  }
  function turn(n) {
    if (img()) img().style.transform = '';
    at = Math.max(0, Math.min(list.length - 1, n)); z = 1; x = y = 0; ready = null; share.disabled = true;
    track.style.transform = `translateX(${-at * 100}%)`; count.textContent = list.length > 1 ? `${at + 1} of ${list.length}` : '';
    slides.forEach((s, i) => {
      s.inert = i !== at;
      if (Math.abs(i - at) > 1) return;
      get(list[i]).then((got) => {
        if (!s.firstChild.src) s.firstChild.src = got.src;
        if (i !== at) return;
        // the share sheet only opens straight after a tap, so the file has to be here before it
        ready = got; share.disabled = false;
        const label = shares() ? 'Share or save' : 'Download'; share.replaceChildren(icon(shares() ? 'share' : 'save')); share.setAttribute('aria-label', label);
      }, () => { if (!s.querySelector('p')) { s.firstChild.hidden = true; s.append(el('p', 'none', "That picture couldn't be opened.")); } });
    });
  }
  function send() {
    if (shares()) return void navigator.share({ files: [ready.file] }).catch((e) => { if (e.name !== 'AbortError') toast("Couldn't share it.", true); });
    const a = el('a'); a.href = ready.src; a.download = ready.file.name; a.click();
  }
  // zooms so that the point under the fingers stays under them
  const middle = (cx, cy) => { const r = stage.getBoundingClientRect(); return [cx - r.left - r.width / 2, cy - r.top - r.height / 2]; };
  function zoom(to, from, now = from) {
    const next = Math.max(1, Math.min(6, to));
    x = now[0] - (from[0] - x) * next / z; y = now[1] - (from[1] - y) * next / z; z = next; place();
  }
  const down = new Map(); let g = null, tapped = { t: 0 };
  const spread = () => { const [a, b] = [...down.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: middle((a.x + b.x) / 2, (a.y + b.y) / 2) }; };
  const begin = (p) => { g = { x0: p.x, y0: p.y, x, y, way: '', t: performance.now() }; };
  stage.addEventListener('pointerdown', (e) => {
    if (down.size > 1 || e.button) return;
    down.set(e.pointerId, { x: e.clientX, y: e.clientY }); try { stage.setPointerCapture(e.pointerId); } catch { /* already up */ }
    d.classList.add('held');
    if (down.size === 1) begin(down.get(e.pointerId));
    else { if (g?.way === 'side') track.style.transform = `translateX(${-at * 100}%)`; if (g?.way === 'down') { img().style.transform = ''; d.style.removeProperty('--seen'); } g = { ...spread(), way: 'pinch' }; }
  });
  stage.addEventListener('pointermove', (e) => {
    const p = down.get(e.pointerId); if (!p) return;
    p.x = e.clientX; p.y = e.clientY;
    if (down.size > 1) { const n = spread(); zoom(z * n.d / g.d, g.mid, n.mid); g = { ...n, way: 'pinch' }; return; }
    const dx = p.x - g.x0, dy = p.y - g.y0;
    if (!g.way) { if (Math.hypot(dx, dy) < 8) return; g.way = z > 1 ? 'pan' : Math.abs(dx) > Math.abs(dy) ? 'side' : dy > 0 ? 'down' : 'none'; }
    if (g.way === 'pan') { x = g.x + dx; y = g.y + dy; place(); }
    if (g.way === 'side') track.style.transform = `translateX(calc(${-at * 100}% + ${(dx > 0 && !at) || (dx < 0 && at === list.length - 1) ? dx / 4 : dx}px))`;
    if (g.way === 'down') { const far = Math.max(0, dy); img().style.transform = `translateY(${far}px)`; d.style.setProperty('--seen', Math.max(.3, 1 - far / 500)); }
  });
  function up(e) {
    if (!down.delete(e.pointerId)) return;
    if (down.size) { begin([...down.values()][0]); g.way = 'pan'; return; } // one finger of a pinch stays on
    d.classList.remove('held');
    const gone = e.type === 'pointercancel', dx = e.clientX - g.x0, dy = e.clientY - g.y0, ms = Math.max(1, performance.now() - g.t);
    if (g.way === 'side') turn(!gone && (Math.abs(dx) > stage.clientWidth / 3 || Math.abs(dx) / ms > .4) ? at - Math.sign(dx) : at);
    else if (g.way === 'down') { if (!gone && (dy > 110 || dy / ms > .6)) return d.close(); img().style.transform = ''; d.style.removeProperty('--seen'); }
    else if (!g.way && !gone) { // two taps close together zoom in, or back out
      const now = performance.now();
      if (now - tapped.t < 320 && Math.hypot(e.clientX - tapped.x, e.clientY - tapped.y) < 40) { zoom(z > 1 ? 1 : 2.5, middle(e.clientX, e.clientY)); tapped = { t: 0 }; } else tapped = { t: now, x: e.clientX, y: e.clientY };
    } else if (g.way === 'pinch' || g.way === 'pan') place();
  }
  stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
  stage.addEventListener('wheel', (e) => { e.preventDefault(); zoom(z * Math.exp(-e.deltaY / 300), middle(e.clientX, e.clientY)); }, { passive: false });
  d.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') turn(at + (e.key === 'ArrowLeft' ? -1 : 1));
    if (e.key === '+' || e.key === '=') zoom(z * 1.5, [0, 0]);
    if (e.key === '-') zoom(z / 1.5, [0, 0]);
  });
  const resized = () => turn(at);
  addEventListener('resize', resized);
  d.addEventListener('close', () => { removeEventListener('resize', resized); d.remove(); });
  document.body.append(d); turn(at); d.showModal();
}
