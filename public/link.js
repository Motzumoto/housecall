// The live connection to the PC's screens: video, sound, and commands both ways.
import { api } from './core.js';

export const QUALITY = {
  auto: { name: 'Auto', about: 'Best picture your connection can carry', max: 40_000, w: 3840, h: 2160 },
  best: { name: 'Best', about: 'Up to 60 Mbps. For home Wi-Fi', max: 60_000, fixed: true, w: 3840, h: 2160 },
  light: { name: 'Light', about: 'About 4 Mbps at 720p. For weak signal or saving data', max: 4_000, w: 1280, h: 720 },
};
export function makeLink({ onEvent, onVideo, onState }) {
  let pc = null, live = null, fast = null, run = 0, next = 1, timer = 0, last = {}, kbps = 0, calm = 0, tries = 0;
  const waiting = new Map(), on = new Map(); // on: stream number -> what it was started with
  const settings = { quality: 'auto', fps: 60 };
  const audio = new Audio(); audio.autoplay = true;

  function stop() {
    run++; clearInterval(timer);
    for (const w of waiting.values()) w.no(new Error('The screen connection closed.'));
    waiting.clear(); on.clear(); last = {};
    const p = pc; pc = live = fast = null; audio.srcObject = null; p?.close();
  }
  async function start() {
    stop(); const mine = run; onState('opening');
    try {
      const { id, sdp } = await api('/api/screen/open', 'POST', {});
      if (mine !== run) return;
      const p = pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
      p.ontrack = ({ track, receiver, transceiver }) => {
        // play frames the moment they arrive instead of saving some up
        try { receiver.jitterBufferTarget = 0; } catch { /* older Safari */ }
        try { receiver.playoutDelayHint = 0; } catch { /* not there */ }
        if (track.kind === 'audio') { audio.srcObject = new MediaStream([track]); audio.play().catch(() => onState('silent')); } else onVideo(Number(transceiver.mid.slice(1)), new MediaStream([track]));
      };
      p.ondatachannel = ({ channel }) => {
        if (channel.label === 'fast') { fast = channel; channel.onmessage = (e) => onEvent(JSON.parse(e.data)); return; }
        live = channel;
        channel.onmessage = (e) => {
          const m = JSON.parse(e.data);
          if (m.re) { const w = waiting.get(m.re); waiting.delete(m.re); if (w) m.error ? w.no(new Error(m.error)) : w.yes(m.ok); } else if (m.ev === 'bye') { stop(); onState('taken'); } else onEvent(m);
        };
        const ready = () => { tries = 0; onState('open'); }; channel.readyState === 'open' ? ready() : channel.onopen = ready;
        channel.onclose = () => { if (mine === run) again(mine); };
      };
      p.onconnectionstatechange = () => { if (mine === run && ['failed', 'disconnected'].includes(p.connectionState)) again(mine, p.connectionState === 'failed' ? 0 : 2500); };
      await p.setRemoteDescription({ type: 'offer', sdp });
      const answer = await p.createAnswer(); // ask for stereo sound
      answer.sdp = answer.sdp.replace(/(a=fmtp:111 [^\r\n]*)/, (l) => (/stereo=1/.test(l) ? l : `${l};stereo=1`));
      await p.setLocalDescription(answer);
      if (p.iceGatheringState !== 'complete') await new Promise((r) => { const t = setTimeout(r, 1500); p.onicegatheringstatechange = () => { if (p.iceGatheringState === 'complete') { clearTimeout(t); r(); } }; });
      if (mine !== run) return;
      const { ok } = await api('/api/screen/answer', 'POST', { id, sdp: p.localDescription.sdp });
      if (mine !== run) return; // a newer attempt replaced this one
      if (!ok) { stop(); return onState('taken'); }
      timer = setInterval(() => measure(p, mine).catch(() => {}), 1000);
      setTimeout(() => { if (mine === run && live?.readyState !== 'open') again(mine); }, 9000);
    } catch (e) { if (mine === run) { onState('trouble', e.message); again(mine, 2500); } }
  }
  function again(mine, wait = 400) { setTimeout(() => { if (mine === run && !(live?.readyState === 'open' && pc?.connectionState === 'connected')) { onState('lost'); tries++; const m = ++run; setTimeout(() => { if (m === run) start(); }, Math.min(tries * 500, 4000)); } }, wait); }

  // ---------- commands ----------
  const put = (c) => { if (live?.readyState === 'open') live.send(JSON.stringify(c)); };
  const quick = (c) => { if (fast?.readyState === 'open' && fast.bufferedAmount < 4000) fast.send(JSON.stringify(c)); else put(c); };
  const ask = (c) => new Promise((yes, no) => { if (live?.readyState !== 'open') return no(new Error('Not connected to the PC yet.')); const id = next++; waiting.set(id, { yes, no }); live.send(JSON.stringify({ ...c, id_: id })); setTimeout(() => { if (waiting.delete(id)) no(new Error('The PC did not answer.')); }, 8000); });

  // ---------- which screens to send, and how good ----------
  const share = () => Math.round(Math.max(600, kbps / Math.max(1, on.size)));
  function show(list) { // [{ s, monitor, hz }]
    const q = QUALITY[settings.quality]; let changed = false;
    if (!kbps || kbps > q.max) kbps = q.fixed ? q.max : Math.min(q.max, 15_000);
    for (const s of [...on.keys()]) if (!list.some((x) => x.s === s)) { on.delete(s); put({ op: 'stop', s }); changed = true; }
    for (const x of list) {
      const key = `${x.monitor} ${settings.quality} ${settings.fps}`;
      if (on.get(x.s) === key) continue;
      on.set(x.s, key); changed = true;
      put({ op: 'start', s: x.s, monitor: x.monitor, w: q.w, h: q.h, fps: Math.min(settings.fps, Math.max(60, x.hz)), kbps: Math.round(kbps / list.length) });
    }
    if (changed) for (const s of on.keys()) put({ op: 'rate', s, kbps: share() });
  }
  async function measure(p, mine) {
    const all = await p.getStats(); if (mine !== run) return;
    let got = 0, lost = 0, bytes = 0, frames = 0, plis = 0, rtt = 0, wait = 0, out = 0;
    for (const r of all.values()) {
      if (r.type === 'inbound-rtp' && r.kind === 'video') { got += r.packetsReceived || 0; lost += r.packetsLost || 0; bytes += r.bytesReceived || 0; frames = Math.max(frames, r.framesDecoded || 0); plis += (r.pliCount || 0) + (r.firCount || 0); wait += r.jitterBufferDelay || 0; out += r.jitterBufferEmittedCount || 0; }
      if (r.type === 'candidate-pair' && r.nominated && r.currentRoundTripTime) rtt = r.currentRoundTripTime * 1000;
    }
    const t = performance.now(), d = last.t ? { s: (t - last.t) / 1000, got: got - last.got, lost: Math.max(0, lost - last.lost), bytes: bytes - last.bytes, frames: frames - last.frames, plis: plis - last.plis, wait: wait - last.wait, out: out - last.out } : null;
    last = { t, got, lost, bytes, frames, plis, wait, out };
    if (!d) return;
    if (d.plis > 0) for (const s of on.keys()) put({ op: 'keyframe', s }); // the picture broke, so ask for a whole one
    const loss = d.got ? d.lost / (d.got + d.lost) : 0, q = QUALITY[settings.quality], was = kbps;
    if (!q.fixed) { // slow down as soon as packets go missing, speed up again carefully
      if (loss > .03 || rtt > 250) { kbps = Math.max(1000, kbps * (loss > .1 ? .55 : .75)); calm = 0; } else if (++calm >= 4 && d.bytes * 8 / 1000 / d.s > kbps * .5) { kbps = Math.min(q.max, kbps * 1.2); calm = 2; }
      if (Math.abs(kbps - was) > 100) for (const s of on.keys()) put({ op: 'rate', s, kbps: share() });
    }
    onState('stats', { fps: Math.max(0, Math.round(d.frames / d.s)), mbps: d.bytes * 8 / 1e6 / d.s, rtt: Math.round(rtt), buffer: d.out > 0 ? Math.round(d.wait / d.out * 1000) : 0, loss });
  }
  function set(k, v) { settings[k] = v; if (k === 'quality') kbps = 0; try { localStorage.setItem('stream', JSON.stringify(settings)); } catch { /* private mode */ } }
  try { Object.assign(settings, JSON.parse(localStorage.getItem('stream') || '{}')); if (!QUALITY[settings.quality]) settings.quality = 'auto'; } catch { /* first time */ }
  return { start, stop, put, quick, ask, show, set, settings, audio, get open() { return live?.readyState === 'open'; } };
}
