// The Claude Code sessions open in terminals on this PC: who is running, what they are saying, and a way to talk to them.
// Reading comes from Claude Code's own session list and transcripts. Talking goes through housecall-host, which types into that one terminal.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { readEntry } from './lib.js';

const HOME = path.join(os.homedir(), '.claude');
const HOST = process.env.HOUSECALL_HOST || path.join(process.env.ProgramFiles, 'Housecall', 'housecall-host.exe');
const TAIL = 2_500_000, MOST = TAIL * 12; // how far back to read; transcripts run to hundreds of megabytes
const bad = (message, code = 409) => Object.assign(new Error(message), { code });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const files = new Map(); // session id -> transcript path

export function listAgents() {
  const found = new Map();
  let names; try { names = fs.readdirSync(path.join(HOME, 'sessions')); } catch { return []; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    let s; try { s = JSON.parse(fs.readFileSync(path.join(HOME, 'sessions', n), 'utf8')); } catch { continue; } // being rewritten: next time
    if (s.kind !== 'interactive' || s.entrypoint !== 'cli' || !alive(s.pid)) continue;
    const was = found.get(s.sessionId);
    if (!was || was.startedAt < s.startedAt) found.set(s.sessionId, s);
  }
  return [...found.values()].sort((a, b) => a.startedAt - b.startedAt).map((s) => ({ id: `s:${s.sessionId}`, pid: s.pid, title: s.name || path.basename(s.cwd), cwd: s.cwd, status: s.status, busy: s.status === 'busy', asking: s.status === 'waiting', updated: s.statusUpdatedAt || s.startedAt, began: s.startedAt, agent: true }));
}
const find = (id) => { const a = listAgents().find((x) => x.id === id); if (!a) throw bad('That session has closed.', 404); return a; };

export function transcript(id) {
  const sid = id.slice(2);
  if (!/^[0-9a-f-]{36}$/.test(sid)) return null;
  if (!files.has(sid)) for (const d of fs.readdirSync(path.join(HOME, 'projects'))) { const f = path.join(HOME, 'projects', d, `${sid}.jsonl`); if (fs.existsSync(f)) { files.set(sid, f); break; } }
  return files.get(sid) || null;
}

// A helper's transcript sits in a folder of the session that started it.
export function helperFile(session, helper) {
  if (!/^[0-9a-f-]{36}$/.test(session) || !/^\w{1,60}$/.test(helper)) return null;
  for (const d of fs.readdirSync(path.join(HOME, 'projects'))) { const f = path.join(HOME, 'projects', d, session, 'subagents', `agent-${helper}.jsonl`); if (fs.existsSync(f)) return f; }
  return null;
}
export const followAgent = (id, put) => follow(() => transcript(id), put);
/** said: [{ at, t, r }], what the user told this helper. Claude Code doesn't put that in the transcript, so it is kept with its place in it. */
export const followHelper = (session, helper, said, put) => follow(() => helperFile(session, helper), put, said);

/** Where to start reading a long transcript: far enough back for a good piece of talk, since a few pictures can fill megabytes. */
export function startOf(file, size, replies = 40) {
  const fd = fs.openSync(file, 'r'); let from = size;
  try {
    while (from > 0 && size - from < MOST && replies > 0) {
      const to = from; from = Math.max(0, to - TAIL);
      const b = Buffer.alloc(to - from); fs.readSync(fd, b, 0, b.length, from);
      for (const line of b.toString('latin1').split('\n')) if (line.includes('"type":"assistant"') && line.includes('"type":"text"')) replies--;
    }
  } finally { fs.closeSync(fd); }
  return from;
}

/** Follows one transcript. put(i, item) is called for every new or changed item. */
function follow(find, put, said) {
  const items = [], tools = new Map(), helper = Boolean(said); let at = 0, rest = Buffer.alloc(0), file = null, started = false, count = 0, next = 0;
  const show = (x) => { items.push(x); if (x.r === 't') tools.set(x.id, items.length - 1); if (started) put(items.length - 1, x); };
  const mine = () => { while (said?.[next]?.at <= count) { const x = said[next++]; show({ r: x.r || 'u', t: x.t }); } };
  const add = (x) => { mine(); show(helper && x.r === 'u' ? { r: 'peer', from: 'the lead', t: x.t } : x); count++; };
  function read() {
    file ??= find(); if (!file) return;
    let size; try { size = fs.statSync(file).size; } catch { return; }
    if (size < at) { at = 0; rest = Buffer.alloc(0); }
    if (size === at) return;
    const from = started ? at : helper ? Math.max(0, size - MOST) : startOf(file, size), cut = !started && from > 0; // a helper's file also holds every request it made
    const b = Buffer.alloc(size - from), fd = fs.openSync(file, 'r');
    try { at = from + fs.readSync(fd, b, 0, b.length, from); } finally { fs.closeSync(fd); }
    let all = Buffer.concat([rest, b]); if (cut) all = all.subarray(all.indexOf(10) + 1);
    const end = all.lastIndexOf(10); rest = Buffer.from(all.subarray(end + 1)); // half a line waits for the rest of it
    for (const line of all.subarray(0, end + 1).toString('utf8').split('\n')) {
      if (!/"type":"(user|assistant)"/.test(line)) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      for (const x of readEntry(e, helper)) {
        if (x.r !== 'done') { add(x); continue; }
        const i = tools.get(x.id); if (i === undefined) continue;
        const { r, id: step, ...result } = x; Object.assign(items[i], result); tools.delete(x.id); if (started) put(i, items[i]);
      }
    }
    if (cut && !started) items.unshift({ r: 'note', t: 'Showing the latest part of this session.' }), tools.forEach((v, k) => tools.set(k, v + 1));
  }
  read(); mine(); started = true;
  const timer = setInterval(() => { try { read(); } catch (e) { console.error('transcript:', e.message); } }, 700);
  return { items, stop: () => clearInterval(timer), found: () => Boolean(file), tell: (t, r) => { said.push({ at: count, t, ...(r && { r }) }); mine(); } };
}

const PIECE = 4_000_000, LOOK_BACK = 600_000_000; // transcripts can be gigabytes, so they are searched from the end, up to here
/** A picture a tool gave back, straight from the transcript: the one that was seen, even if the file has changed since. */
export async function pictureOf(file, step, n) {
  if (!file || !/^[\w-]{1,80}$/.test(step)) return null;
  const f = await fs.promises.open(file), want = Buffer.from(`"tool_use_id":"${step}"`);
  try {
    const { size } = await f.stat(), read = async (from, to) => { const b = Buffer.alloc(to - from); let at = 0; for (let got = 1; got && at < b.length; at += got) got = (await f.read(b, at, b.length - at, from + at)).bytesRead; return b.subarray(0, at); };
    for (let end = size; end > 0 && size - end < LOOK_BACK;) {
      const from = Math.max(0, end - PIECE), hit = (await read(from, Math.min(size, end + want.length - 1))).lastIndexOf(want);
      if (hit < 0) { end = from; continue; }
      let a = from + hit, z = a; // the whole line around it
      for (let i = -1; i < 0 && a > 0;) { const p = Math.max(0, a - PIECE); i = (await read(p, a)).lastIndexOf(10); a = i < 0 ? p : p + i + 1; }
      for (let i = -1; i < 0 && z < size;) { const to = Math.min(size, z + PIECE); i = (await read(z, to)).indexOf(10); z = i < 0 ? to : z + i; }
      let e = null; try { e = JSON.parse((await read(a, z)).toString('utf8')); } catch { /* still being written */ }
      const blocks = Array.isArray(e?.message?.content) ? e.message.content : [], pics = [blocks.find((b) => b.type === 'tool_result' && b.tool_use_id === step)?.content].flat().filter((x) => x?.type === 'image' && x.source?.type === 'base64');
      if (pics[n]) return { type: pics[n].source.media_type, data: Buffer.from(pics[n].source.data, 'base64') };
      end = a;
    }
    return null;
  } finally { await f.close(); }
}

/** The latest items of a session, read once. */
export function recent(id) {
  const file = transcript(id); if (!file) return [];
  const size = fs.statSync(file).size, from = Math.max(0, size - 1_000_000), b = Buffer.alloc(size - from), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, b, 0, b.length, from); } finally { fs.closeSync(fd); }
  return b.toString('utf8').split('\n').slice(from ? 1 : 0).filter((l) => /"type":"(user|assistant)"/.test(l)).flatMap((l) => { try { return readEntry(JSON.parse(l)); } catch { return []; } });
}

function terminal(pid, cmd) {
  return new Promise((yes, no) => {
    const p = spawn(HOST, ['console', String(pid)], { windowsHide: true }); let out = '';
    const t = setTimeout(() => { p.kill(); no(bad('The terminal did not answer.')); }, 20_000);
    p.stdout.setEncoding('utf8'); p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => { clearTimeout(t); no(bad("The part that types into terminals isn't installed.")); });
    p.on('close', () => { clearTimeout(t); try { const r = JSON.parse(out); r.error ? no(bad(r.error)) : yes(r.ok); } catch { no(bad('The terminal did not answer.')); } });
    p.stdin.on('error', () => {}); p.stdin.end(JSON.stringify(cmd));
  });
}
const lines = new Map(); // one message at a time per session, so two can't mix
function inTurn(id, job) { const p = (lines.get(id) || Promise.resolve()).then(job); const q = p.catch(() => {}); lines.set(id, q); q.then(() => { if (lines.get(id) === q) lines.delete(id); }); return p; }

export const tellAgent = (id, text) => inTurn(id, () => terminal(find(id).pid, { op: 'type', text }));
export const agentKeys = (id, keys) => { if (!Array.isArray(keys) || !keys.length || keys.length > 10) throw bad('Bad request.', 400); return inTurn(id, () => terminal(find(id).pid, { op: 'keys', keys: keys.map(String) })); };
export const agentScreen = (id) => terminal(find(id).pid, { op: 'screen' });
