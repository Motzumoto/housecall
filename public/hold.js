// Hold a message (or right-click it, or press Enter on it): copy it, quote part of it, or select its words.
import { button, copy, el, icon, sheet, toast } from './core.js';

const MESSAGE = '.me, .it, .peer';
const OWN = 'a, button, input, textarea, pre, .table, .path-link, summary'; // these keep their own hold and right-click

/** log: the conversation. source(message) gives its text as written. quote(text) puts it in the message box. */
export function holds(log, source, quote) {
  const message = (t) => { const m = t.closest(MESSAGE); return m?.parentElement === log ? m : null; };
  function show(msg, from) {
    const text = source(msg) ?? msg.innerText, block = from.closest('p, li, h2, h3, h4'), part = block && msg.contains(block) ? block.innerText : text;
    const row = (name, label, go) => { const b = button('file', '', () => { box.close(); go(); }); b.append(icon(name), el('span', '', label)); return b; };
    const box = sheet('Message',
      row('copy', 'Copy', async () => (await copy(text)) ? toast('Copied') : toast("Couldn't copy", true)),
      row('reply', 'Reply to this part', () => quote(part)),
      row('select', 'Select text', () => sheet('Select text', el('div', 'choose', text))));
  }
  let timer = 0, x = 0, y = 0, scrolled = 0, fired = false, until = 0;
  const cancel = () => { clearTimeout(timer); log.querySelector('.holding')?.classList.remove('holding'); };
  log.parentElement.addEventListener('scroll', () => { scrolled = performance.now(); cancel(); }, { passive: true });
  log.addEventListener('pointerdown', (e) => {
    cancel(); fired = false;
    const msg = message(e.target);
    // a touch that only stops a fling is not a hold
    if (e.pointerType === 'mouse' || !e.isPrimary || !msg || e.target.closest(OWN) || performance.now() - scrolled < 150) return;
    x = e.clientX; y = e.clientY; msg.classList.add('holding');
    timer = setTimeout(() => { cancel(); fired = true; show(msg, e.target); }, 450);
  });
  addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) cancel(); }, { passive: true });
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { cancel(); if (fired) { fired = false; until = performance.now() + 400; } }, true);
  addEventListener('click', (e) => { if (fired || performance.now() < until) { e.preventDefault(); e.stopPropagation(); until = 0; } }, true); // the lift is not a tap
  log.addEventListener('contextmenu', (e) => {
    const msg = message(e.target);
    if (!msg || e.target.closest(OWN) || String(getSelection())) return;
    e.preventDefault(); cancel(); show(msg, e.target);
  });
  log.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches(MESSAGE) && message(e.target)) { e.preventDefault(); show(e.target, e.target); } });
}
