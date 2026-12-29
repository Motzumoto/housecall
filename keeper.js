// Runs Claude Code for one chat, apart from Housecall, so the chat keeps working when Housecall is updated, restarted or crashes.
// server.js starts a copy of this file from outside the program folder, which an update replaces, and talks to it over a named pipe.
// Keep what goes over the pipe the same: after an update, a new server.js talks to keepers that were already running.
//   first          the keeper says { nonce }, Housecall { nonce, proof, from }, the keeper { proof }. Each proves it has the key without sending it.
//   to the keeper  { in } a line for claude, { ack } everything up to there is saved, { kill }
//   from it        { n, line } what claude said, or { n, gone } when claude ended and why
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const AWAY_MS = 24 * 3600_000; // with nobody connected and claude silent for this long, it closes
const row = (m) => `${JSON.stringify(m)}\n`, fresh = () => randomBytes(24).toString('hex');
const prove = (key, side, theirs, ours) => createHmac('sha256', key).update(`${side} ${theirs} ${ours}`).digest('hex');
const proven = (said, want) => { if (typeof said !== 'string') return false; const a = Buffer.from(said), b = Buffer.from(want); return a.length === b.length && timingSafeEqual(a, b); };
const isNonce = (x) => typeof x === 'string' && /^[0-9a-f]{48}$/.test(x);
const parse = (line) => { try { const m = JSON.parse(line); return m && typeof m === 'object' ? m : null; } catch { return null; } };
const STRANGER_MS = 5000, STRANGER_MAX = 1000; // how long, and how much, someone may say before proving themselves
function lines(stream, each, known = () => true) {
  let buf = ''; stream.setEncoding('utf8');
  stream.on('data', (d) => {
    buf += d; for (let i; !stream.destroyed && (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) each(line); }
    if (!known() && buf.length > STRANGER_MAX) { buf = ''; stream.destroy(); }
  });
}

// ---------- the keeper itself ----------
function keep() {
  const job = JSON.parse(process.env.HOUSECALL_KEEP); delete process.env.HOUSECALL_KEEP; // claude doesn't get to see it
  // shortcut: what Housecall hasn't saved yet waits in memory. Put it in a file if chats ever run for days without Housecall.
  let held = [], n = 0, who = null, err = '', over = false, away = null;
  const p = spawn(job.exe, job.args, { cwd: job.cwd, env: process.env, windowsHide: true });
  // claude starts programs of its own, so end the whole tree
  const kill = () => { spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => p.kill()).on('close', () => process.exit(0)); };
  const wait = () => { clearTimeout(away); if (!who) away = setTimeout(kill, AWAY_MS); };
  const put = (m) => { m.n = ++n; held.push(m); if (who) who.write(row(m)); else wait(); };
  const saved = (upTo) => { held = held.filter((m) => m.n > upTo); if (over && !held.length) process.exit(0); };
  const end = (why) => { if (!over) { over = true; put({ gone: why }); } };
  lines(p.stdout, (line) => put({ line }));
  p.stderr.setEncoding('utf8'); p.stderr.on('data', (d) => { err = (err + d).slice(-600); });
  p.stdin.on('error', () => {});
  p.on('error', (e) => end(e.message)); p.on('exit', () => setTimeout(() => end(err.trim()), 200)); // its last words can still be on their way
  net.createServer((sock) => {
    let known = false; const nonce = fresh(); const slow = setTimeout(() => sock.destroy(), STRANGER_MS); sock.on('error', () => {}); sock.write(row({ nonce }));
    sock.on('close', () => { clearTimeout(slow); if (who === sock) { who = null; wait(); } });
    lines(sock, (line) => {
      const m = parse(line); if (!m) return sock.destroy();
      if (!known) {
        if (!isNonce(m.nonce) || !proven(m.proof, prove(job.key, 'housecall', nonce, m.nonce))) return sock.destroy();
        known = true; clearTimeout(slow); const before = who; who = sock; before?.destroy(); clearTimeout(away); sock.write(row({ proof: prove(job.key, 'keeper', m.nonce, nonce) }));
        held = held.filter((x) => x.n > m.from); for (const x of held) sock.write(row(x));
        return;
      }
      if (typeof m.in === 'string') p.stdin.write(`${m.in}\n`);
      if (m.ack) saved(m.ack);
      if (m.kill) kill();
    }, () => known);
  }).listen(`\\\\.\\pipe\\${job.pipe}`);
  wait();
}

// ---------- Housecall's side ----------
/** The folder keepers run from: a copy of node and of this file. Older ones go once nothing runs from them. */
function keeperFolder(home) {
  const me = fileURLToPath(import.meta.url), name = createHash('sha256').update(fs.readFileSync(me)).update(process.version).digest('hex').slice(0, 12), dir = path.join(home, name), node = path.join(dir, 'node.exe');
  if (fs.existsSync(node)) return dir;
  fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(me, path.join(dir, 'keeper.mjs')); fs.copyFileSync(process.execPath, `${node}.tmp`); fs.renameSync(`${node}.tmp`, node);
  for (const old of fs.readdirSync(home)) if (old !== name) try { fs.rmSync(path.join(home, old, 'node.exe'), { force: true }); fs.rmSync(path.join(home, old), { recursive: true, force: true }); } catch { /* a chat still runs from it */ }
  return dir;
}
/** job: { pipe, key, exe, args, cwd } */
export function startKeeper(home, job, env) {
  const dir = keeperFolder(home);
  spawn(path.join(dir, 'node.exe'), [path.join(dir, 'keeper.mjs')], { cwd: dir, env: { ...env, HOUSECALL_KEEP: JSON.stringify(job) }, detached: true, windowsHide: true, stdio: 'ignore' }).on('error', (e) => console.error('keeper:', e.message)).unref();
}
/** Connects to a keeper and hears everything after number `from`. joined says whether it was there. Nothing is sent or believed before it has proven itself. */
export function reach({ pipe, key }, from, on, tries) {
  let sock = null, over = false, ready; const queue = [], joined = new Promise((yes) => { ready = yes; });
  const write = (m) => { if (sock) sock.write(row(m)); else queue.push(m); };
  const lost = () => { ready(false); if (!over) { over = true; on.gone(''); } };
  (function join(left) {
    const s = net.connect(`\\\\.\\pipe\\${pipe}`), nonce = fresh(), slow = setTimeout(() => s.destroy(), STRANGER_MS); let met = false, theirs = '';
    s.on('error', () => {});
    s.on('connect', () => { met = true; });
    s.on('close', () => { clearTimeout(slow); if (met || left <= 1) lost(); else if (!over || queue.length) setTimeout(join, 100, left - 1); });
    lines(s, (line) => {
      const m = parse(line); if (!m) return s.destroy();
      if (!theirs) { if (!isNonce(m.nonce)) return s.destroy(); theirs = m.nonce; return s.write(row({ nonce, proof: prove(key, 'housecall', theirs, nonce), from })); }
      if (!sock) { if (!proven(m.proof, prove(key, 'keeper', nonce, theirs))) return s.destroy(); clearTimeout(slow); sock = s; for (const q of queue.splice(0)) s.write(row(q)); return ready(true); }
      if (over) return; if (m.gone === undefined) return on.line(m.n, m.line); over = true; write({ ack: m.n }); on.gone(m.gone);
    }, () => Boolean(sock));
  })(tries);
  return { joined, say: (o) => write({ in: JSON.stringify(o) }), ack: (n) => { if (!over) write({ ack: n }); }, end: () => { over = true; write({ kill: true }); } };
}

if (process.env.HOUSECALL_KEEP) keep();
