// Game controls on the glass: an Xbox controller, or mouse and keys. A controller paired with the phone works at the same time.
import { button, el, toast } from './core.js';

const B = { up: 1, down: 2, left: 4, right: 8, start: 16, back: 32, ls: 64, rs: 128, lb: 256, rb: 512, a: 4096, b: 8192, x: 16384, y: 32768 };
export function makeGame({ stage, link, onExit }) {
  const root = el('div', 'game'); root.hidden = true; stage.append(root);
  const pad = { b: 0, lt: 0, rt: 0, lx: 0, ly: 0, rx: 0, ry: 0 }; let kind = 'pad', on = false, raf = 0, sent = '', real = false;
  try { kind = localStorage.getItem('game') || 'pad'; } catch { /* private mode */ }
  const held = new Set();

  // a zone that follows one finger; several can be used at once
  function zone(cls, { start, move, end }) {
    const n = el('div', `pad-zone ${cls}`); let id = null, x0 = 0, y0 = 0, lx = 0, ly = 0;
    n.addEventListener('pointerdown', (e) => { if (id !== null) return; e.preventDefault(); e.stopPropagation(); n.setPointerCapture(e.pointerId); id = e.pointerId; x0 = lx = e.clientX; y0 = ly = e.clientY; n.classList.add('on'); start?.(e, n); });
    n.addEventListener('pointermove', (e) => { if (e.pointerId !== id) return; e.stopPropagation(); move?.(e.clientX - x0, e.clientY - y0, e.clientX - lx, e.clientY - ly, n); lx = e.clientX; ly = e.clientY; });
    const up = (e) => { if (e.pointerId !== id) return; e.stopPropagation(); id = null; n.classList.remove('on'); end?.(n, Math.hypot(e.clientX - x0, e.clientY - y0), e); };
    n.addEventListener('pointerup', up); n.addEventListener('pointercancel', up);
    return n;
  }
  const key = (vk, down) => { if (down === held.has(vk)) return; down ? held.add(vk) : held.delete(vk); link.put({ op: 'key', vk, down }); };
  const hit = (cls, text, down, up) => { const z = zone(`hit ${cls}`, { start: () => { navigator.vibrate?.(6); down(); }, end: up }); z.append(text); z.setAttribute('role', 'button'); z.setAttribute('aria-label', text); return z; };
  const btn = (cls, text, bit) => hit(cls, text, () => { pad.b |= bit; push(); }, () => { pad.b &= ~bit; push(); });
  const vk = (cls, text, code) => hit(cls, text, () => key(code, true), () => key(code, false));
  const mouse = (cls, text, b) => hit(cls, text, () => link.put({ op: 'down', b }), () => link.put({ op: 'up', b }));

  function stick(cls, set) {
    const knob = el('i'), R = 58;
    const z = zone(`stick ${cls}`, {
      start(e, n) { const r = n.getBoundingClientRect(); knob.style.left = `${e.clientX - r.left}px`; knob.style.top = `${e.clientY - r.top}px`; },
      move(dx, dy) { const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / R); knob.style.transform = `translate(${dx / d * k * R}px, ${dy / d * k * R}px)`; set(dx / d * k, dy / d * k); },
      end() { knob.style.cssText = ''; set(0, 0); },
    });
    z.append(knob); return z;
  }
  function push() { const now = JSON.stringify(pad); if (now === sent) return; sent = now; const c = { op: 'pad', ...pad }; link.put(c); }
  let aim = null;
  function look() { // mouse aim: sent once per frame, fractions carried over
    if (aim && (Math.abs(aim.x) >= 1 || Math.abs(aim.y) >= 1)) { const x = Math.trunc(aim.x), y = Math.trunc(aim.y); aim.x -= x; aim.y -= y; link.quick({ op: 'by', x, y }); }
  }
  function poll() {
    raf = on ? requestAnimationFrame(poll) : 0; look();
    const g = navigator.getGamepads ? [...navigator.getGamepads()].find((p) => p?.connected && p.mapping === 'standard') : null;
    if (!g) { if (real) { real = false; root.classList.remove('real'); Object.assign(pad, { b: 0, lt: 0, rt: 0, lx: 0, ly: 0, rx: 0, ry: 0 }); push(); } return; }
    if (!real) { real = true; root.classList.add('real'); toast('Using your controller'); }
    const v = (i) => g.buttons[i]?.value || 0, dead = (a) => (Math.abs(a) < .08 ? 0 : a);
    pad.b = [B.a, B.b, B.x, B.y, B.lb, B.rb, 0, 0, B.back, B.start, B.ls, B.rs, B.up, B.down, B.left, B.right].reduce((s, bit, i) => s | (v(i) > .5 ? bit : 0), 0);
    pad.lt = v(6); pad.rt = v(7); pad.lx = dead(g.axes[0]); pad.ly = -dead(g.axes[1]); pad.rx = dead(g.axes[2]); pad.ry = -dead(g.axes[3]); push();
  }
  function build() {
    const top = el('div', 'game-top', button('quiet', 'Leave game controls', onExit), button('quiet', kind === 'pad' ? 'Use mouse and keys' : 'Use a controller', () => { let_go(); kind = kind === 'pad' ? 'keys' : 'pad'; try { localStorage.setItem('game', kind); } catch { /* private mode */ } build(); }));
    if (kind === 'pad') {
      root.replaceChildren(top,
        stick('left', (x, y) => { pad.lx = x; pad.ly = -y; push(); }), stick('right', (x, y) => { pad.rx = x; pad.ry = -y; push(); }),
        hit('lt', 'LT', () => { pad.lt = 1; push(); }, () => { pad.lt = 0; push(); }), hit('rt', 'RT', () => { pad.rt = 1; push(); }, () => { pad.rt = 0; push(); }), btn('lb', 'LB', B.lb), btn('rb', 'RB', B.rb),
        el('div', 'face', btn('y', 'Y', B.y), btn('x', 'X', B.x), btn('b', 'B', B.b), btn('a', 'A', B.a)),
        el('div', 'cross', btn('u', '↑', B.up), btn('l', '←', B.left), btn('r', '→', B.right), btn('d', '↓', B.down)),
        el('div', 'middle', btn('', 'Back', B.back), btn('', 'L3', B.ls), btn('', 'R3', B.rs), btn('', 'Start', B.start)));
    } else {
      const four = (x, y) => { key(0x57, y < -.35); key(0x53, y > .35); key(0x41, x < -.35); key(0x44, x > .35); };
      root.replaceChildren(top,
        stick('left', four),
        zone('aim', { start: () => { aim = { x: 0, y: 0, t: performance.now() }; }, move: (_, __, dx, dy) => { const v = 1.6 + Math.min(Math.hypot(dx, dy) * .06, 1.6); aim.x += dx * v; aim.y += dy * v; }, end: (n, far, e) => { if (far < 8 && e.type === 'pointerup' && performance.now() - aim.t < 220) { link.put({ op: 'down', b: 0 }); setTimeout(() => link.put({ op: 'up', b: 0 }), 45); } } }),
        mouse('rt', 'Left click', 0), mouse('lt', 'Right click', 2),
        el('div', 'side-keys', vk('', 'Jump', 0x20), vk('', 'Crouch', 0x11), vk('', 'Run', 0x10), vk('', 'E', 0x45), vk('', 'R', 0x52), vk('', 'F', 0x46), vk('', 'Q', 0x51), vk('', 'G', 0x47)),
        el('div', 'middle', vk('', 'Esc', 0x1B), vk('', 'Tab', 0x09), ...[1, 2, 3, 4, 5].map((n) => vk('', String(n), 0x30 + n)), hit('', 'Wheel up', () => link.put({ op: 'wheel', y: 120, x: 0 })), hit('', 'Wheel down', () => link.put({ op: 'wheel', y: -120, x: 0 }))));
    }
  }
  function let_go() { for (const k of [...held]) key(k, false); Object.assign(pad, { b: 0, lt: 0, rt: 0, lx: 0, ly: 0, rx: 0, ry: 0 }); if (sent) { link.put({ op: 'padoff' }); sent = ''; } aim = null; }
  return {
    get on() { return on; },
    show(yes) {
      if (yes === on) return;
      on = yes; root.hidden = !yes;
      if (yes) { build(); if (kind === 'pad') link.ask({ op: 'pad', ...pad }).catch((e) => toast(e.message, true)); poll(); } else { let_go(); cancelAnimationFrame(raf); }
    },
  };
}
