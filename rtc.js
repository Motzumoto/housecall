// Joins one phone to the screen host: video and sound out, commands in. Everything on this link is encrypted end to end by WebRTC.
import net from 'node:net';
import { randomInt, randomUUID } from 'node:crypto';
import dc from 'node-datachannel';

const PIPE = `\\\\.\\pipe\\${process.env.HOUSECALL_PIPE || 'housecall'}`;
const FIRST_PORT = Number(process.env.HOUSECALL_MEDIA || 8480);
const SCREENS = 3;
const refuse = (message) => Object.assign(new Error(message), { code: 503 });
const COMMANDS = new Set(['start', 'stop', 'rate', 'keyframe', 'to', 'by', 'down', 'up', 'wheel', 'key', 'chord', 'text', 'release', 'pad', 'padoff', 'copyget', 'copyset', 'windows', 'front', 'close', 'snap', 'lock', 'sleep', 'power']);
let now = null;

const join = (name) => new Promise((yes, no) => { const s = net.connect(PIPE + name); s.once('connect', () => yes(s)); s.once('error', no); });
async function reachHost() {
  for (let i = 0; ; i++) {
    let a; try { a = await join('-in'); const b = await join('-out'); return [a, b]; } catch (e) {
      a?.destroy();
      if (i >= 25) throw refuse(e.code === 'ENOENT' ? "The screen service isn't running on the PC." : 'The screen is busy. Try again.');
      await new Promise((r) => setTimeout(r, 200)); // it reopens a moment after the last viewer leaves
    }
  }
}

function end(s) {
  if (!s || s.ended) return;
  s.ended = true; clearTimeout(s.wait); if (now === s) now = null;
  s.cmd?.destroy(); s.out?.destroy();
  try { s.pc?.close(); } catch { /* already closed */ }
}
export function closeScreen() { if (now) { try { now.live?.sendMessage('{"ev":"bye"}'); } catch { /* gone */ } end(now); } }
closeScreen.answer = (id, sdp) => { if (now?.id !== id) return false; now.agree(sdp); now.pc.setRemoteDescription(sdp, 'answer'); return true; };

/** reachable(address) says which of this PC's addresses the phone may be told about. */
export async function openScreen(reachable) {
  closeScreen(); // the newest device wins
  const s = now = { id: randomUUID(), ended: false };
  s.wait = setTimeout(() => end(s), 20_000);
  try { [s.cmd, s.out] = await reachHost(); } catch (e) { end(s); throw e; }
  if (s.ended) { s.cmd.destroy(); s.out.destroy(); throw refuse('Opened on another device.'); }
  for (const p of [s.cmd, s.out]) { p.on('error', () => {}); p.on('close', () => { if (!s.ended) console.log(new Date().toISOString(), 'the screen host closed the connection'); end(s); }); }

  const pc = s.pc = new dc.PeerConnection('housecall', { iceServers: [], portRangeBegin: FIRST_PORT, portRangeEnd: FIRST_PORT + 19, disableAutoNegotiation: true, forceMediaTransport: true });
  const track = (media, clock, frames) => {
    const ssrc = randomInt(1, 2 ** 32 - 1), name = media.mid();
    media.addSSRC(ssrc, 'housecall', name, name);
    const x = { t: pc.addTrack(media), clock, mid: name };
    x.agree = (sdp) => { // called with the phone's answer, which says which of the offered formats it took
      const part = sdp.split(/\r?\nm=/).find((m) => new RegExp(`\\na=mid:${name}\\r?\\n`).test(m + '\n')), pt = Number(/^\S+ \d+ \S+ (\d+)/.exec(part || '')?.[1]);
      if (!pt) return;
      const cfg = x.cfg = new dc.RtpPacketizationConfig(ssrc, 'housecall', pt, clock); x.base = cfg.timestamp;
      const pack = frames ? new dc.H264RtpPacketizer('StartSequence', cfg, 1180) : new dc.RtpPacketizer(cfg);
      pack.addToChain(new dc.RtcpSrReporter(cfg)); pack.addToChain(new dc.RtcpNackResponder(2048));
      if (frames) pack.addToChain(new dc.PacingHandler(200_000_000, 2)); // spreads a big frame out so Wi-Fi doesn't drop the end of it
      x.t.setMediaHandler(pack);
    };
    return x;
  };
  const videos = Array.from({ length: SCREENS }, (_, i) => { const v = new dc.Video(`v${i}`, 'SendOnly'); ['640c2a', '64002a', '42e02a'].forEach((level, n) => v.addH264Codec(96 + n, `profile-level-id=${level};packetization-mode=1;level-asymmetry-allowed=1`)); return track(v, 90_000, true); });
  const a = new dc.Audio('a', 'SendOnly'); a.addOpusCodec(111, 'minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1');
  const sound = track(a, 48_000, false);
  s.agree = (sdp) => { for (const x of [...videos, sound]) x.agree(sdp); };
  const play = (x, micros, data) => { if (!x.cfg || !x.t.isOpen()) return; x.cfg.timestamp = (x.base + Math.round(micros * x.clock / 1e6)) >>> 0; try { x.t.sendMessageBinary(data); } catch { /* closing */ } };

  s.live = pc.createDataChannel('live'); // in order, nothing lost: commands, answers, events
  s.fast = pc.createDataChannel('fast', { unordered: true, maxRetransmits: 0 }); // pointer positions: only the newest matters
  const command = (raw) => {
    let c; try { c = JSON.parse(raw); } catch { return; }
    if (!COMMANDS.has(c?.op) || s.ended) return;
    const b = Buffer.from(JSON.stringify(c)), h = Buffer.alloc(4); h.writeUInt32LE(b.length);
    s.cmd.write(Buffer.concat([h, b]));
  };
  let hello = '';
  s.live.onMessage(command); s.fast.onMessage(command);
  s.live.onOpen(() => { clearTimeout(s.wait); if (hello) s.live.sendMessage(hello); });
  pc.onStateChange((st) => { if (['closed', 'failed', 'disconnected'].includes(st)) { if (!s.ended) console.log(new Date().toISOString(), 'phone', st); end(s); } });

  let held = [], size = 0;
  s.out.on('data', (d) => {
    held.push(d); size += d.length;
    for (;;) {
      if (size < 4) return;
      if (held[0].length < 4) held = [Buffer.concat(held)];
      const n = held[0].readUInt32LE(0);
      if (size < n + 4) return;
      const all = held.length > 1 ? Buffer.concat(held) : held[0], m = all.subarray(4, n + 4);
      held = all.length > n + 4 ? [all.subarray(n + 4)] : []; size -= n + 4;
      if (m[0] === 2) { const v = videos[m[1]]; if (v) play(v, Number(m.readBigUInt64LE(3)), m.subarray(11)); } else if (m[0] === 3) play(sound, Number(m.readBigUInt64LE(1)), m.subarray(9)); else {
        const text = m.toString('utf8', 1);
        if (text.startsWith('{"all"')) hello = text; // the monitor list, repeated to a phone that connects after it was sent
        const ch = text.includes('"ev":"pointer"') ? s.fast : s.live;
        try { if (ch.isOpen()) ch.sendMessage(text); } catch { /* closing */ }
      }
    }
  });

  const sdp = await new Promise((yes, no) => {
    const t = setTimeout(() => no(refuse("Couldn't start the connection.")), 8000);
    pc.onGatheringStateChange((g) => { if (g === 'complete') { clearTimeout(t); yes(pc.localDescription().sdp); } });
    pc.setLocalDescription('offer');
  }).catch((e) => { end(s); throw e; });
  const lines = sdp.split(/\r?\n/).filter((l) => !l.startsWith('a=candidate') || reachable(l.split(' ')[4]));
  return { id: s.id, sdp: lines.join('\r\n') };
}
