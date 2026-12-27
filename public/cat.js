// The house cat. Lives on the message box, watches your finger, hunts the moth, sleeps when nothing happens.
// Rub it to pet it, tap to boop it, lift it up and let go to drop it. Boop it too much and it leaves for a bit.
import { $, still } from './core.js';

const FUR = '#46506a', DARK = '#353d52', PALE = '#7b87a3', EYE = '#ffc46b', PINK = '#d9948c';
export function makeCat({ floor, moth, scareMoth }) {
  const node = $('cat'), c = node.querySelector('canvas'), g = c.getContext('2d'), W = 170, H = 170, FX = 85, FY = 140;
  let st = 'sit', since = 0, x = null, y = 0, vx = 0, vy = 0, dir = -1, goal = null, raf = 0, slow = 0, last = 0, t = 0;
  let look = { x: 0, y: 0, at: -1e9 }, grab = null, swing = 0, swingV = 0, squash = 0, boops = [], love = 0, words = [], next = 4, blink = 2, paw = 0;
  const set = (s) => { if (st !== s) { st = s; since = t; } };
  const say = (text) => { words = words.filter((w) => t - w.t < .5).slice(-1); words.push({ text, t, s: Math.random() < .5 ? -1 : 1 }); };
  const pick = (a) => a[Math.floor(Math.random() * a.length)];

  // ---------- drawing: feet at 0,0, up is negative ----------
  function fill(col, f) { g.fillStyle = col; g.beginPath(); f(); g.fill(); }
  function oval(col, x0, y0, rx, ry, r = 0) { fill(col, () => g.ellipse(x0, y0, rx, ry, r, 0, 7)); }
  function line(col, w, ...p) { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(p[0], p[1]); if (p.length === 8) g.bezierCurveTo(...p.slice(2)); else for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.stroke(); }
  function head(hx, hy, { shut, cross, wide, side = 0, tilt = 0 } = {}) {
    g.save(); g.translate(hx, hy); g.rotate(tilt);
    const back = cross ? 5 : 0;
    for (const k of [-1, 1]) {
      fill(FUR, () => { g.moveTo(k * 13, -2); g.lineTo(k * (13 + back), -19 + back * 1.6); g.lineTo(k * 3, -10); });
      fill(PINK, () => { g.moveTo(k * 11, -6); g.lineTo(k * (11.500 + back), -14.500 + back * 1.6); g.lineTo(k * 6, -9); });
    }
    oval(FUR, 0, 0, 14, 11.500);
    line(DARK, 1.6, 0, -11, 0, -7); line(DARK, 1.6, -4, -10.500, -3.500, -7.500); line(DARK, 1.6, 4, -10.500, 3.500, -7.500);
    const closed = shut || blink < .11;
    for (const k of [-1, 1]) {
      const ex = k * 5.800 + side * 2;
      if (closed) { g.strokeStyle = '#141824'; g.lineWidth = 1.7; g.beginPath(); g.arc(ex, shut ? -2.500 : -1, 3.400, .25, Math.PI - .25); g.stroke(); continue; }
      oval(EYE, ex, -1, 3.900, cross ? 2.300 : 4.200); oval('#10131c', ex + look.x * 1.7, -1 + look.y * 1.5, wide ? 2.900 : 1.500, cross ? 2 : 3.400);
      if (cross) line(DARK, 2.200, ex - k * 4, -2.200, ex + k * 4, -4.600);
    }
    oval(PALE, side * 2, 5.200, 5.200, 3.600); fill(PINK, () => { g.moveTo(-1.900 + side * 2, 2.800); g.lineTo(1.900 + side * 2, 2.800); g.lineTo(side * 2, 4.900); });
    for (const k of [-1, 1]) { line(PALE, .8, k * 8, 4, k * 19, 2.500); line(PALE, .8, k * 8, 5.500, k * 18.500, 7); }
    g.restore();
  }
  function front() { // sitting, facing you
    const purr = love > 0 ? Math.sin(t * 60) * .5 : 0, up = Math.sin(t * 2.2) * .6, sway = Math.sin(t * (st === 'cross' ? 9 : 1.6));
    line(FUR, 6.500, 10, -5, 26, -2, 30 + sway * 4, -8, 27 + sway * 7, -21);
    fill(FUR, () => { g.moveTo(-17, 0); g.bezierCurveTo(-21, -18, -11, -34 - up, 0, -34 - up); g.bezierCurveTo(11, -34 - up, 21, -18, 17, 0); });
    oval(PALE, 0, -16, 7.500, 11); line(DARK, 2, -16, -14, -11, -15); line(DARK, 2, -15, -20, -10, -20.500); line(DARK, 2, 16, -14, 11, -15); line(DARK, 2, 15, -20, 10, -20.500);
    if (paw > 0) { const p = Math.sin(paw * 9) * 7, k = look.x < 0 ? -1 : 1; line(FUR, 7, k * 7, -17, k * (17 + p), -31 - p); oval(PALE, k * (17 + p), -31 - p, 4.200, 3.800); oval(PALE, -k * 6, -2.500, 5.500, 3); } else { oval(PALE, -6, -2.500, 5.500, 3); oval(PALE, 6, -2.500, 5.500, 3); }
    head(look.x * 2 + purr, -42 - up + look.y * 1.5, { shut: love > 0, cross: st === 'cross', tilt: love > 0 ? Math.sin(t * 3) * .14 : look.x * .09, wide: st === 'watch' });
  }
  function asleep() {
    const up = Math.sin(t * 1.7) * 1.2;
    oval(FUR, 0, -11 - up / 2, 25, 11.500 + up / 2); line(DARK, 2, 2, -22 - up, 4, -16); line(DARK, 2, 9, -21 - up, 10, -15); line(DARK, 2, 16, -18, 16, -13);
    line(FUR, 6.500, 22, -5, 14, 1, 0, 0, -12, -3); head(-15, -11 - up * .4, { shut: true, tilt: -.16 });
  }
  function sideways(walk, low, air) {
    const ph = t * 13, wig = low ? Math.sin(t * 24) * 2.200 : 0, h = low ? 10 : 17;
    line(FUR, 6, -17, -h - 2, -29, -h - 3, -30, -h - 17 + wig * 2, -25 + Math.sin(t * 4) * 4, -h - 26);
    for (const [lx, o] of [[-13, 0], [11, Math.PI], [-9, Math.PI], [15, 0]]) { const s = air ? (lx > 0 ? 12 : -12) : walk ? Math.sin(ph + o) * 6 : 0, lift = walk ? Math.max(0, Math.cos(ph + o)) * 3 : 0; line(o ? DARK : FUR, 6, lx + wig * (lx < 0), -h, lx + s, -2 - lift - (air ? 5 : 0)); oval(PALE, lx + s + 1, -2 - lift - (air ? 5 : 0), 3.600, 2.300); }
    oval(FUR, wig * .5, -h - 2, 21, 9.500); for (const s of [-9, -3, 3]) line(DARK, 2, s + wig * .5, -h - 11, s + 1, -h - 5);
    g.save(); g.scale(dir, 1); const face = look.x; look.x = Math.abs(face); g.scale(dir, 1); head(21, -h - 9 + (low ? 3 : 0), { side: 1, wide: low || air }); look.x = face; g.restore();
  }
  function dangling() {
    g.translate(0, -52); g.rotate(swing); g.translate(0, 52);
    const k = Math.sin(t * 7) * 2;
    line(FUR, 6, 0, 2, 4, 12, -6 - k, 18, 2 + k * 2, 24);
    fill(FUR, () => { g.moveTo(-11, -40); g.bezierCurveTo(-14, -20, -15, -4, -9, 3); g.lineTo(9, 3); g.bezierCurveTo(15, -4, 14, -20, 11, -40); });
    oval(PALE, 0, -16, 6.500, 15);
    for (const s of [-1, 1]) { line(FUR, 6.500, s * 9, -30, s * 15 + k * .4, -21); oval(PALE, s * 15 + k * .4, -20, 4, 3.600); line(FUR, 7, s * 7, 0, s * 8 - k * .5, 9); oval(PALE, s * 8 - k * .5, 11, 4.500, 3.500); }
    head(0, -46, { wide: true });
  }
  function paint() {
    const d = Math.min(devicePixelRatio || 1, 3);
    if (c.width !== W * d) { c.width = W * d; c.height = H * d; }
    g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H); g.lineCap = g.lineJoin = 'round';
    g.save(); g.translate(FX, FY); g.scale(1 + squash * .22, 1 - squash * .3);
    if (st === 'held') dangling();
    else if (st === 'sleep') asleep();
    else if (['walk', 'crouch', 'jump', 'fall'].includes(st)) { g.scale(dir, 1); if (st === 'jump') g.rotate(Math.max(-.6, Math.min(.6, vy / 900))); sideways(st === 'walk', st === 'crouch', st === 'jump' || st === 'fall'); } else front();
    g.restore();
    g.font = '600 13px "Instrument Sans", sans-serif'; g.textAlign = 'center';
    for (const w of words) { const a = (t - w.t) / 1.5; if (a > 1) continue; g.globalAlpha = Math.min(1, (1 - a) * 2); g.fillStyle = '#efe7d8'; g.fillText(w.text, FX + w.s * (26 + a * 8), FY - 62 - a * 20); }
    g.globalAlpha = 1;
    node.style.transform = `translate(${x}px, ${y - document.body.getBoundingClientRect().top}px)`;
  }

  // ---------- living ----------
  function tick(now) {
    const dt = Math.min((now - last) / 1000 || .016, .05); last = now; t += dt;
    const f = floor(), lo = f.left + 30, hi = f.right - 30, for_ = t - since, m = moth();
    if (x === null) { x = hi - 30; y = f.y; }
    blink -= dt; if (blink < 0) blink = 2 + Math.random() * 4;
    love = Math.max(0, love - dt); paw = Math.max(0, paw - dt); squash += (0 - squash) * Math.min(1, dt * 9);
    // eyes: your finger if it just moved, else the moth
    const eye = now - look.at < 2500 ? look.p : m;
    if (eye) { const dx = eye.x - x, dy = eye.y - (y - 42), d = Math.hypot(dx, dy) || 1, k = Math.min(1, dt * 10); look.x += (dx / d * Math.min(1, d / 50) - look.x) * k; look.y += (dy / d * Math.min(1, d / 50) - look.y) * k; }
    if (st === 'held') {
      const px = x; x += (grab.x - x) * Math.min(1, dt * 22); y += (grab.y + 52 - y) * Math.min(1, dt * 22);
      swingV += (-swing * 60 - swingV * 4 - (x - px) / dt * .055) * dt; swing = Math.max(-1, Math.min(1, swing + swingV * dt));
      vx = (x - px) / dt;
    } else if (st === 'jump' || st === 'fall') {
      vy += 1900 * dt; x += vx * dt; y += vy * dt;
      if (x < lo || x > hi) { x = Math.max(lo, Math.min(hi, x)); vx *= -.4; }
      if (st === 'jump' && m && Math.hypot(m.x - x, m.y - (y - 24)) < 46) scareMoth();
      if (y >= f.y && vy > 0) { y = f.y; squash = Math.min(1, vy / 900); if (vy > 1100) say(pick(['oof', 'mrow'])); vx = vy = 0; set('sit'); next = 2 + Math.random() * 3; }
    } else {
      y = f.y; if (st !== 'away') x = Math.max(lo, Math.min(hi, x));
      if (st === 'walk') {
        dir = goal > x ? 1 : -1; x += dir * 82 * dt;
        if (Math.abs(goal - x) < 4) { if (m && Math.abs(m.x - x) < 150 && Math.random() < .6) { dir = m.x > x ? 1 : -1; set('crouch'); } else set('sit'); next = 5 + Math.random() * 9; }
      } else if (st === 'crouch') {
        if (for_ > 1.1) { const to = grab?.toy || m || { x: x + dir * 60, y: y - 40 }; dir = to.x > x ? 1 : -1; const T = .42; vx = Math.max(-460, Math.min(460, (to.x - x) / T)); vy = Math.max(-760, Math.min(-330, (to.y - y + 20) / T - 1900 * T / 2)); grab = null; set('jump'); }
      } else if (st === 'away') {
        x += (for_ < 6 ? 260 : -120) * dt; x = Math.min(x, f.right + 130); if (for_ > 6 && x < hi - 10) { set('sit'); next = 6; say('...'); }
      } else if (st === 'cross') { if (for_ > 1.2) { set('away'); dir = 1; } } else if (st === 'sleep') {
        if (for_ % 3.200 < dt) say('z');
      } else { // sitting
        next -= dt;
        if (love > 0) next = Math.max(next, 2);
        else if (now - look.at > 70_000 && for_ > 15) set('sleep');
        else if (next < 0) { next = 6 + Math.random() * 10; const hunt = m && Math.random() < .55; goal = Math.max(lo, Math.min(hi, hunt ? m.x + (x > m.x ? 70 : -70) : lo + Math.random() * (hi - lo))); if (Math.abs(goal - x) > 25) set('walk'); }
      }
    }
    if (still.matches && !grab) { paint(); raf = 0; return; }
    paint();
    // a calm cat needs few frames, which saves the phone's battery
    const calm = ['sit', 'sleep'].includes(st) && !love && !paw && squash < .02 && now - look.at > 600;
    if (calm) { raf = 0; slow = setTimeout(() => { slow = 0; if (!node.hidden) raf = requestAnimationFrame(tick); }, st === 'sleep' ? 110 : 45); } else raf = requestAnimationFrame(tick);
  }
  function wake() {
    if (document.hidden) return;
    node.hidden = false;
    if (slow) { clearTimeout(slow); slow = 0; }
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
  }
  function hide() { node.hidden = true; cancelAnimationFrame(raf); clearTimeout(slow); raf = slow = 0; if (st === 'held') { grab = null; set('sit'); } }

  // ---------- messing with it ----------
  let hand = null;
  node.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    e.preventDefault(); e.stopPropagation(); node.setPointerCapture(e.pointerId);
    hand = { id: e.pointerId, x: e.clientX, y: e.clientY, rub: 0, lx: e.clientX, t: e.timeStamp };
  });
  node.addEventListener('pointermove', (e) => {
    if (!hand || e.pointerId !== hand.id) return;
    e.stopPropagation(); look.p = { x: e.clientX, y: e.clientY }; look.at = performance.now();
    if (st === 'held') { grab = { x: e.clientX, y: e.clientY }; return; }
    hand.rub += Math.abs(e.clientX - hand.lx); hand.lx = e.clientX;
    if (hand.y - e.clientY > 26 && hand.y - e.clientY > Math.abs(e.clientX - hand.x) * .8) { grab = { x: e.clientX, y: e.clientY }; swing = swingV = love = 0; set('held'); say(pick(['mrrp?', 'hey', 'meow'])); } else if (hand.rub > 24 && !['away', 'jump', 'fall'].includes(st)) { if (love <= 0) say('prrr'); else if (Math.random() < .012) say(pick(['prrr', 'prrrr'])); love = 1.1; boops = []; if (st !== 'sleep' || hand.rub > 90) set('sit'); }
    wake();
  });
  const drop = (e) => {
    if (!hand || e.pointerId !== hand.id) return;
    e.stopPropagation(); const h = hand; hand = null;
    if (st === 'held') { grab = null; vx = Math.max(-700, Math.min(700, vx)); vy = 0; dir = vx < 0 ? -1 : 1; set('fall'); } else if (h.rub < 12 && e.type === 'pointerup') {
      boops = [...boops.filter((b) => t - b < 4), t];
      if (boops.length >= 5) { boops = []; say('hmph'); set('cross'); } else if (st === 'sleep') { set('sit'); squash = .5; say('mm?'); } else if (['sit', 'walk', 'crouch'].includes(st)) { set('sit'); squash = .35; paw = .7; say(pick(['mrp', 'mew', 'boop', '!'])); }
    }
    next = 3; wake();
  };
  node.addEventListener('pointerup', drop); node.addEventListener('pointercancel', drop);
  // wiggle a mouse or finger near it and it will go for that
  let wig = 0, lp = null;
  addEventListener('pointermove', (e) => {
    if (node.hidden || hand) return;
    const p = { x: e.clientX, y: e.clientY }; look.p = p; look.at = performance.now();
    wig = lp ? wig * .93 + Math.hypot(p.x - lp.x, p.y - lp.y) : 0; lp = p;
    if (wig > 330 && st === 'sit' && !love && x !== null && Math.hypot(p.x - x, p.y - (y - 30)) < 190 && t - since > 2.500) { wig = 0; dir = p.x > x ? 1 : -1; grab = { toy: p }; set('crouch'); }
    wake();
  }, { passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !node.hidden) wake(); });
  return { wake, hide };
}
