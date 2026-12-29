// Runs Claude Code for one chat, apart from Housecall, so the chat keeps working when Housecall is updated, restarted or crashes.
// server.js starts a copy of this file from outside the program folder, which an update replaces, and talks to it over a named pipe.
// Keep what goes over the pipe the same: after an update, a new server.js talks to keepers that were already running.
//   to the keeper: { key, from } first, then { in } a line for claude, { ack } everything up to there is saved, { kill }
//   from it:       { n, line } what claude said, or { n, gone } when claude ended and why
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const AWAY_MS = 24 * 3600_000; // with nobody connected and claude silent for this long, it closes
const row = (m) => `${JSON.stringify(m)}\n`;
function lines(stream, each) {
  let buf = ''; stream.setEncoding('utf8');
  stream.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) each(line); } });
}

// ---------- the keeper itself ----------
function keep() {
  const job = JSON.parse(process.env.HOUSECALL_KEEP); delete process.env.HOUSECALL_KEEP; // claude doesn't get to see it
  const key = Buffer.from(job.key);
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
    let known = false;
    sock.on('error', () => {}); sock.on('close', () => { if (who === sock) { who = null; wait(); } });
    lines(sock, (line) => {
      let m; try { m = JSON.parse(line); } catch { return sock.destroy(); }
      if (!known) {
        const said = Buffer.from(String(m.key)); if (said.length !== key.length || !timingSafeEqual(said, key)) return sock.destroy();
        known = true; const before = who; who = sock; before?.destroy(); clearTimeout(away);
        held = held.filter((x) => x.n > m.from); for (const x of held) sock.write(row(x));
        return;
      }
      if (typeof m.in === 'string') p.stdin.write(`${m.in}\n`);
      if (m.ack) saved(m.ack);
      if (m.kill) kill();
    });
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
/** Connects to a keeper and hears everything after number `from`. joined says whether it was there. */
export function reach({ pipe, key }, from, on, tries) {
  let sock = null, over = false, ready; const queue = [], joined = new Promise((yes) => { ready = yes; });
  const write = (m) => { if (sock) sock.write(row(m)); else queue.push(m); };
  const lost = () => { ready(false); if (!over) { over = true; on.gone(''); } };
  (function join(left) {
    const s = net.connect(`\\\\.\\pipe\\${pipe}`); let up = false;
    s.on('error', () => {});
    s.on('connect', () => { up = true; sock = s; s.write(row({ key, from })); for (const m of queue.splice(0)) s.write(row(m)); ready(true); });
    s.on('close', () => { if (up || left <= 1) lost(); else if (!over || queue.length) setTimeout(join, 100, left - 1); });
    lines(s, (line) => { if (over) return; const m = JSON.parse(line); if (m.gone === undefined) return on.line(m.n, m.line); over = true; write({ ack: m.n }); on.gone(m.gone); });
  })(tries);
  return { joined, say: (o) => write({ in: JSON.stringify(o) }), ack: (n) => { if (!over) write({ ack: n }); }, end: () => { over = true; write({ kill: true }); } };
}

if (process.env.HOUSECALL_KEEP) keep();
