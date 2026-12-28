// Housecall's chats, files and settings. Runs as the signed-in user and answers only to front.js, on this PC.
// Each chat keeps one claude.exe running while it is in use, so follow-ups are quick.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Console } from 'node:console';
import { toolItem, askItem, safeName, changes, lastWords, httpCode } from './lib.js';
import { reply, listModels, cleanUrl, kindOf } from './ai.js';
import { makeMcp, readServers, aboutServer } from './mcp.js';
import { pushTo } from './push.js';
import { listApps, openApp } from './apps.js';
import { listAgents, follow, recent, tellAgent, agentKeys, agentScreen } from './agents.js';
import { getSettings, setSetting, setRaw, setMemory, changeServer } from './settings.js';

const PORT = Number(process.env.HOUSECALL_BACK || 8471);
const LINK = process.env.HOUSECALL_LINK || path.join(process.env.ProgramData, 'Housecall', 'link.txt');
const link = Buffer.from(fs.readFileSync(LINK, 'utf8').trim());
const DATA = process.env.HOUSECALL_DATA || path.join(process.env.LOCALAPPDATA, 'Housecall');
// looked up each time, so installing Claude Code later needs no restart
function findClaude() {
  const places = [path.join(os.homedir(), '.local', 'bin'), ...(process.env.PATH || '').split(';').filter(Boolean)].map((d) => path.join(d, 'claude.exe'));
  return process.env.HOUSECALL_CLAUDE || places.find((f) => fs.existsSync(f));
}
function claude() {
  const found = findClaude();
  if (!found) throw Object.assign(new Error("Claude Code isn't on this PC yet. Install it from claude.com/claude-code, run claude once to sign in, then try again."), { code: 409 });
  return found;
}
const CHATS = path.join(DATA, 'chats');
const UPLOADS = path.join(DATA, 'uploads');
const BACKUPS = path.join(DATA, 'backups');
const AI = path.join(DATA, 'ai.json');
const MAX_UPLOAD = 2 * 1024 ** 3;
const CHOICES = { // what each chat can be set to
  model: ['default', 'fable', 'opus', 'sonnet', 'haiku'],
  effort: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
  mode: ['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions'],
};
const OWN_MODES = ['default', 'acceptEdits', 'bypassPermissions']; // the ones that work without Claude Code
const IDLE_MS = 30 * 60_000;
const NOTE = 'The user is reading this in Housecall, a small web chat, usually on a phone and away from this PC. ' +
  'Keep replies short and easy to read on a narrow screen. They can approve requests and answer AskUserQuestion here, but cannot see dialogs that open on the PC. ' +
  'To hand them a file, write its full Windows path in backticks: they can tap it to open or download it.';

fs.mkdirSync(CHATS, { recursive: true });
fs.mkdirSync(UPLOADS, { recursive: true });
if (process.argv.includes('--log')) { // started by Windows, with nowhere to print
  const file = path.join(DATA, 'chats.log');
  try { if (fs.statSync(file).size > 1e6) fs.renameSync(file, path.join(DATA, 'chats.old.log')); } catch { /* no log yet */ }
  globalThis.console = new Console(fs.createWriteStream(file, { flags: 'a' }));
}

// Antivirus and search can hold a file for a moment, so a save that fails is tried again later instead of ending the app.
function writeJson(file, value) {
  try { fs.writeFileSync(file + '.tmp', JSON.stringify(value)); fs.renameSync(file + '.tmp', file); return true; } catch (e) { console.error(`could not save ${path.basename(file)} yet: ${e.code}`); return false; }
}

// ---------- chats ----------
const chats = new Map(); // id -> saved chat
const live = new Map(); // id -> { proc, busy, ... }
const viewers = new Set(); // { res, chat }
const saveTimers = new Map();

for (const f of fs.readdirSync(CHATS)) {
  if (!f.endsWith('.json')) continue;
  try {
    const c = JSON.parse(fs.readFileSync(path.join(CHATS, f), 'utf8'));
    if (c.busy) { c.busy = false; c.items.push({ r: 'note', t: 'Housecall restarted before this reply finished.' }); }
    for (const it of c.items) if (it.r === 'ask' && it.state === 'open') it.state = 'gone';
    chats.set(c.id, { effort: 'default', mode: 'auto', cwd: os.homedir(), ...c });
  } catch (e) { console.error(`could not read chat ${f}: ${e.message}`); }
}

// What answers the chats: Claude Code, a model server on this PC, a service with a key, or nothing. Chosen the first time someone signs in.
let ai = null;
try { ai = JSON.parse(fs.readFileSync(AI, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') console.error('could not read ai.json:', e.message); }
let aiChosen = Boolean(ai) || chats.size > 0; // someone updating keeps what they had
ai = { claude: true, local: '', api: null, model: 'default', servers: {}, allow: [], ...ai }; // allow: MCP tools that no longer ask
const mcp = makeMcp(() => ai.servers, path.join(DATA, 'mcp'));
const confOf = (kind) => (kind === 'local' ? ai.local && { url: ai.local } : kind === 'api' ? ai.api : null);
const usable = (model) => typeof model === 'string' && (CHOICES.model.includes(model) ? ai.claude : /^(local|api):.{1,200}$/.test(model) && Boolean(confOf(kindOf(model))));
function saveAi(next) {
  ai = { ...ai, ...next };
  if (!usable(ai.model)) ai.model = ai.claude ? 'default' : '';
  if (!writeJson(AI, ai)) throw new Error('could not save ai.json');
  aiChosen = true; agentsNow = ''; toAll();
}
async function aiStatus() {
  const models = {}, problems = {};
  await Promise.all(['local', 'api'].map(async (k) => { const conf = confOf(k); if (conf) try { models[k] = await listModels(conf, 5000); } catch (e) { problems[k] = e.message; } }));
  return { set: aiChosen, claude: ai.claude, found: Boolean(findClaude()), local: ai.local, api: ai.api?.url || '', model: ai.model, models, problems, // never the keys themselves
    servers: Object.entries(ai.servers).map(([name, s]) => ({ name, about: aboutServer(s), ...mcp.state(name), allow: ai.allow.filter((r) => r.startsWith(`${name}: `)).map((r) => r.slice(name.length + 2)) })) };
}

const fileOf = (id) => path.join(CHATS, id + '.json');
function saveNow(c) {
  clearTimeout(saveTimers.get(c.id)); saveTimers.delete(c.id);
  if (chats.has(c.id) && !writeJson(fileOf(c.id), c)) saveSoon(c);
}
function saveSoon(c) {
  if (!saveTimers.has(c.id)) saveTimers.set(c.id, setTimeout(() => saveNow(c), 800));
}
const waitingOn = (c) => c.busy && c.items.some((x) => x.r === 'ask' && x.state === 'open');
const summary = (c) => ({ id: c.id, title: c.title, model: c.model, effort: c.effort, mode: c.mode, cwd: c.cwd, started: c.started, updated: c.updated, busy: c.busy, asking: waitingOn(c) });
let usage = null, commands = [];
const list = () => [...chats.values()].sort((a, b) => b.updated - a.updated).map(summary);
const send = (v, msg) => v.res.write(`data: ${JSON.stringify(msg)}\n\n`);
const toChat = (id, msg) => { for (const v of viewers) if (v.chat === id) send(v, msg); };
const toAll = () => { const msg = { k: 'list', chats: list(), agents: agentList(), usage }; for (const v of viewers) send(v, msg); };

// terminal sessions: looked at only while someone has the page open or wants notifications
const phones = pushTo(DATA, writeJson, 'https://github.com/Motzumoto/housecall'), seen = new Map();
let agentsNow = '[]';
const agentList = () => (ai.claude ? listAgents() : []).map(({ pid, ...a }) => a);
const following = new Map(); // agent id -> { items, stop }
setInterval(() => {
  if (!viewers.size && !phones.any()) { seen.clear(); return; }
  const agents = agentList(), now = JSON.stringify(agents);
  if (now !== agentsNow) { agentsNow = now; toAll(); }
  if (!phones.any()) return seen.clear();
  for (const a of changes(seen, [...agents, ...list()], Date.now())) {
    if ([...viewers].some((v) => v.chat === a.id)) continue; // already looking at it
    let body = 'It closed before finishing.'; if (!a.closed) try { body = lastWords(a.agent ? recent(a.id) : chats.get(a.id).items, a.needs); } catch (e) { console.error('notification text:', e.message); body = a.needs ? 'It has a question for you.' : 'Finished.'; }
    if (body) phones.tell({ id: a.id, title: a.needs ? `${a.title} needs you` : a.title, body }, a.needs);
  }
}, 1500).unref();
function openAgent(id) {
  if (!following.has(id)) following.set(id, follow(id, (i, item) => toChat(id, { k: 'item', i, item })));
  return following.get(id);
}
function closeAgent(id) { if (id && following.has(id) && ![...viewers].some((v) => v.chat === id)) { following.get(id).stop(); following.delete(id); } }

function push(c, item) {
  c.items.push(item);
  toChat(c.id, { k: 'item', i: c.items.length - 1, item });
  saveSoon(c);
  return c.items.length - 1;
}
function setBusy(c, busy) {
  if (c.busy === busy) return;
  c.busy = busy; c.updated = Date.now();
  toAll(); saveNow(c);
}

// Claude's own variables are read fresh from Windows each time, so changing one never needs a Housecall restart.
function childEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLAUDE|^HOUSECALL/.test(k)) delete env[k];
  delete env.ANTHROPIC_BASE_URL;
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Environment'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    for (const [, k, v] of out.matchAll(/^ +((?:CLAUDE|ANTHROPIC)\w*) +REG_\w+ +(.+?)\r?$/gm)) env[k] = v;
  } catch { /* none set: claude uses its own login */ }
  return env;
}

function dropAsks(c, id) {
  c.items.forEach((it, i) => {
    if (it.r !== 'ask' || it.state !== 'open' || (id && it.id !== id)) return;
    it.state = 'gone'; toChat(c.id, { k: 'item', i, item: it });
  });
  saveSoon(c); toAll();
}

function stopProc(id) {
  const s = live.get(id);
  if (!s) return;
  live.delete(id); clearTimeout(s.idle); s.dead = true;
  const c = chats.get(id); if (c) dropAsks(c);
  if (s.own) return s.stop.abort();
  // claude starts helper processes, so end the whole tree
  spawn('taskkill', ['/PID', String(s.proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => s.proc.kill());
}

// A chat without Claude Code runs right here, one reply at a time.
function answerOwn(c, text) {
  const s = { own: true, stop: new AbortController(), asks: new Map(), dead: false };
  live.set(c.id, s);
  (c.msgs ||= []).push({ role: 'user', content: text });
  reply(c, confOf(kindOf(c.model)), s, {
    push: (item) => push(c, item),
    text: (i, d) => { c.items[i].t += d; toChat(c.id, { k: 'text', i, d }); saveSoon(c); },
    done: (i, res) => { Object.assign(c.items[i], res); toChat(c.id, { k: 'item', i, item: c.items[i] }); saveSoon(c); },
    mcp: { tools: mcp.tools, call: mcp.call, allowed: (rule) => ai.allow.includes(rule) },
    ask: (item) => new Promise((yes, no) => {
      s.asks.set(item.id, yes); s.stop.signal.addEventListener('abort', () => no(s.stop.signal.reason), { once: true });
      push(c, item); toAll();
    }),
  }).catch((e) => { if (!s.dead) push(c, { r: 'note', t: s.stop.signal.aborted ? 'Stopped.' : e.message }); }).finally(() => {
    if (s.dead) return;
    live.delete(c.id); dropAsks(c); setBusy(c, false);
  });
}

function open(c) {
  const have = live.get(c.id);
  if (have) return have;
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', c.mode, '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio', '--append-system-prompt', NOTE,
    ...(c.started ? ['--resume', c.session] : ['--session-id', c.session]),
    ...(c.model === 'default' ? [] : ['--model', c.model]), ...(c.effort === 'default' ? [] : ['--effort', c.effort])];
  const proc = spawn(claude(), args, { cwd: c.cwd, env: childEnv(), windowsHide: true });
  const s = { proc, asks: new Map(), text: null, streamed: new Set(), msg: null, stopping: false, err: '', dead: false, idle: null };
  live.set(c.id, s);
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line || s.dead) continue;
      let e; try { e = JSON.parse(line); } catch { console.error('unreadable line from claude'); continue; }
      onEvent(c, s, e);
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => { s.err = (s.err + d).slice(-600); });
  proc.stdin.on('error', () => {});
  const gone = (why) => {
    if (s.dead) return;
    s.dead = true; live.delete(c.id); clearTimeout(s.idle); dropAsks(c);
    if (c.busy) { push(c, { r: 'note', t: `Claude closed before finishing. ${why}`.trim() }); setBusy(c, false); }
  };
  proc.on('error', (e) => gone(e.message));
  proc.on('exit', () => gone(s.err.trim()));
  return s;
}

function onEvent(c, s, e) {
  if (e.type === 'control_request' && e.request.subtype === 'can_use_tool') {
    s.asks.set(e.request_id, e.request);
    push(c, askItem(e.request_id, e.request)); toAll();
    return;
  }
  if (e.type === 'control_cancel_request') { s.asks.delete(e.request_id); dropAsks(c, e.request_id); return; }
  if (e.type === 'rate_limit_event') usage = Object.fromEntries(Object.entries(e.rate_limit_info?.unifiedWindows || {}).map(([k, v]) => [k, { used: v.utilization, resets: v.resetsAt }]));
  if (e.parent_tool_use_id) return; // a helper agent's own chatter
  if (e.type === 'system' && e.subtype === 'init' && e.slash_commands) { const no = new Set(e.terminal_slash_commands || []); commands = e.slash_commands.filter((x) => !no.has(x)).sort(); }
  if (e.type === 'system' && e.subtype === 'init' && !c.started) { c.started = true; c.session = e.session_id; saveSoon(c); }
  if (e.type === 'stream_event') {
    const ev = e.event;
    if (ev.type === 'message_start') { s.msg = ev.message.id; s.text = null; clearTimeout(s.idle); setBusy(c, true); }
    if (ev.type === 'content_block_start') {
      s.text = null;
      if (ev.content_block.type === 'text') { push(c, { r: 'a', t: '' }); s.text = c.items.length - 1; s.streamed.add(s.msg); }
    }
    if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta' && s.text !== null) {
      c.items[s.text].t += ev.delta.text;
      toChat(c.id, { k: 'text', i: s.text, d: ev.delta.text });
      saveSoon(c);
    }
  }
  if (e.type === 'assistant') {
    for (const b of e.message.content) {
      if (b.type === 'tool_use') push(c, toolItem(b));
      // errors arrive as a whole message without being streamed
      if (b.type === 'text' && b.text && !s.streamed.has(e.message.id)) { push(c, { r: 'a', t: b.text }); s.streamed.add(e.message.id); }
    }
  }
  if (e.type === 'user' && Array.isArray(e.message.content)) {
    for (const b of e.message.content) {
      if (b.type !== 'tool_result') continue;
      const i = c.items.findLastIndex((x) => x.id === b.tool_use_id);
      if (i < 0) continue;
      const out = typeof b.content === 'string' ? b.content : (b.content || []).map((x) => x.text || `[${x.type}]`).join('\n');
      Object.assign(c.items[i], { ok: !b.is_error, out: out.slice(0, 4000) });
      toChat(c.id, { k: 'item', i, item: c.items[i] });
      saveSoon(c);
    }
  }
  if (e.type === 'result') {
    if (s.stopping) push(c, { r: 'note', t: 'Stopped.' });
    else if (e.is_error && !s.streamed.size) push(c, { r: 'note', t: String(e.result || (e.errors || []).join(' ') || 'Something went wrong on the PC.') });
    s.stopping = false; s.text = null; s.streamed.clear();
    setBusy(c, false);
    clearTimeout(s.idle); s.idle = setTimeout(() => stopProc(c.id), IDLE_MS);
  }
}

// Changed options apply from the next message: claude is reopened with them and picks the chat back up.
function setOptions(c, b) {
  let changed = false;
  if (b.model && b.model !== c.model) {
    if (!usable(b.model)) throw Object.assign(new Error('That model is not set up. Look under AI in Settings.'), { code: 409 });
    if (c.items.length && kindOf(b.model) !== kindOf(c.model)) throw Object.assign(new Error('Start a new chat to switch to that one. This conversation stays where it is.'), { code: 409 });
    c.model = b.model; changed = true;
  }
  if (kindOf(c.model) !== 'claude' && !OWN_MODES.includes(b.mode || c.mode)) b = { ...b, mode: 'default' };
  for (const k of ['effort', 'mode']) if (CHOICES[k].includes(b[k]) && b[k] !== c[k]) { c[k] = b[k]; changed = true; }
  if (changed) stopProc(c.id);
  return changed;
}
// only files that came in through this page
const attached = (list) => (Array.isArray(list) ? list : []).map((f) => String(f)).filter((f) => path.dirname(path.dirname(path.resolve(f))) === path.resolve(UPLOADS) && fs.existsSync(f)).map((f) => ({ path: f, name: path.basename(f), size: fs.statSync(f).size }));
const withFiles = (files) => (files.length ? `\n\nFiles I attached, saved on this PC:\n${files.map((f) => f.path).join('\n')}` : '');
const isFolder = (p) => { try { return typeof p === 'string' && path.isAbsolute(p) && fs.statSync(p).isDirectory(); } catch { return false; } };

function answer(c, { id, allow, always, answers, note }) {
  const s = live.get(c.id), r = s?.asks.get(id), i = c.items.findLastIndex((x) => x.id === id && x.r === 'ask');
  if (!r || i < 0) throw Object.assign(new Error('Nothing is waiting for that any more.'), { code: 409 });
  if (s.own) {
    s.asks.delete(id); c.items[i].state = allow ? 'yes' : 'no';
    const rule = allow === true && always === true && c.items[i].always?.[0]; if (rule && !ai.allow.includes(rule)) saveAi({ allow: [...ai.allow, rule] });
    toChat(c.id, { k: 'item', i, item: c.items[i] }); saveSoon(c); toAll();
    return r({ allow: allow === true, note: typeof note === 'string' ? note.trim() : '' });
  }
  let input = r.input;
  if (allow && r.tool_name === 'AskUserQuestion') input = { ...r.input, answers: Object.fromEntries((r.input.questions || []).map((q) => [q.question, String(answers?.[q.question] ?? '')])) };
  const response = allow ? { behavior: 'allow', updatedInput: input, ...(always && r.permission_suggestions && { updatedPermissions: r.permission_suggestions }) }
    : { behavior: 'deny', message: typeof note === 'string' && note.trim() ? `The user said no: ${note.trim()}` : 'The user said no.' };
  s.asks.delete(id);
  s.proc.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id, response } }) + '\n');
  Object.assign(c.items[i], { state: allow ? 'yes' : 'no', ...(input.answers && { answers: input.answers }) });
  toChat(c.id, { k: 'item', i, item: c.items[i] }); saveSoon(c); toAll();
}

// ---------- http ----------
const VIEW = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
function sendFile(req, res, file, view) {
  let st; try { st = path.isAbsolute(file) && fs.statSync(file); } catch { st = null; }
  if (!st?.isFile()) return json(res, 404, { error: "That file isn't on the PC." });
  const type = view && VIEW[path.extname(file).toLowerCase()];
  const head = { 'Content-Type': type || 'application/octet-stream', 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes', 'Content-Disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(file)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}` };
  // iPhones ask for videos in pieces
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let from = 0, to = st.size - 1, code = 200;
  if (m && (m[1] || m[2]) && st.size) {
    if (m[1]) { from = Number(m[1]); if (m[2]) to = Math.min(to, Number(m[2])); } else from = Math.max(0, st.size - Number(m[2]));
    if (from > to) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    code = 206; head['Content-Range'] = `bytes ${from}-${to}/${st.size}`;
  }
  res.writeHead(code, { ...head, 'Content-Length': st.size ? to - from + 1 : 0 });
  if (!st.size) return res.end();
  return pipeline(fs.createReadStream(file, { start: from, end: to }), res).catch(() => {});
}
function listFolder(at) {
  if (!at) return { path: '', up: null, items: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((d) => `${d}:\\`).filter((d) => fs.existsSync(d)).map((d) => ({ name: d, path: d, folder: true })) };
  if (!isFolder(at)) throw Object.assign(new Error("That folder isn't on the PC."), { code: 404 });
  const dir = path.resolve(at), items = [];
  let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw Object.assign(new Error("Windows won't open that folder."), { code: 403 }); }
  for (const f of names) {
    const full = path.join(dir, f.name);
    try { const st = fs.statSync(full); items.push({ name: f.name, path: full, folder: st.isDirectory(), size: st.size, changed: st.mtimeMs }); } catch { /* in use or not allowed: leave it out */ }
  }
  items.sort((a, b) => b.folder - a.folder || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { path: dir, up: path.dirname(dir) === dir ? '' : path.dirname(dir), items };
}
async function upload(req, res, name) {
  const dir = path.join(UPLOADS, `${Date.now()}-${randomBytes(4).toString('hex')}`), file = path.join(dir, safeName(name || 'file'));
  if (Number(req.headers['content-length']) > MAX_UPLOAD) return json(res, 413, { error: 'That file is over 2 GB.' });
  fs.mkdirSync(dir);
  let size = 0;
  try {
    await pipeline(req, async function* (src) { for await (const d of src) { size += d.length; if (size > MAX_UPLOAD) throw Object.assign(new Error('That file is over 2 GB.'), { code: 413 }); yield d; } }, fs.createWriteStream(file, { flags: 'wx' }));
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
  return json(res, 200, { path: file, name: path.basename(file), size });
}

const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
async function body(req) {
  let s = '';
  for await (const d of req) { s += d; if (s.length > 2_000_000) throw Object.assign(new Error('That message is too long.'), { code: 413 }); }
  try { return Object(JSON.parse(s)); } catch { throw Object.assign(new Error('Bad request.'), { code: 400 }); }
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const said = Buffer.from(String(req.headers['x-housecall'] || ''));
  if (said.length !== link.length || !timingSafeEqual(said, link)) return json(res, 403, { error: 'Blocked.' });
  if (url.pathname === '/api/events') {
    const want = url.searchParams.get('chat') || '', c = chats.get(want), agent = want.startsWith('s:') && agentList().find((a) => a.id === want);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    const v = { res, chat: c?.id || agent?.id };
    send(v, { k: 'list', chats: list(), agents: agentList(), usage });
    if (agent) send(v, { k: 'chat', chat: { ...agent, items: openAgent(agent.id).items.slice(-600) }, skip: Math.max(0, openAgent(agent.id).items.length - 600) });
    if (c) send(v, { k: 'chat', chat: { ...summary(c), items: c.items } });
    viewers.add(v);
    const beat = setInterval(() => res.write(': beat\n\n'), 20_000);
    res.on('close', () => { viewers.delete(v); clearInterval(beat); closeAgent(v.chat); });
    return;
  }
  if (url.pathname === '/api/send' && req.method === 'POST') {
    const b = await body(req), { chat } = b, text = typeof b.text === 'string' ? b.text : '';
    const files = attached(b.files);
    if (!text.trim() && !files.length) return json(res, 400, { error: 'Write a message first.' });
    let c = chats.get(chat);
    if (chat && !c) return json(res, 404, { error: 'That chat was deleted.' });
    if (c?.busy) return json(res, 409, { error: 'Still working on the last message.' });
    const model = b.model || c?.model || ai.model;
    if (!usable(model)) return json(res, 409, { error: c ? 'What this chat used is turned off. Turn it on under AI in Settings, or start a new chat.' : 'Choose what answers your chats first, under AI in Settings.' });
    if (kindOf(model) === 'claude') claude(); // says so now, before a chat is made
    if (!c) {
      c = { id: randomUUID(), session: randomUUID(), started: false, model, effort: 'default', mode: 'auto', cwd: isFolder(b.cwd) ? path.resolve(b.cwd) : os.homedir(), title: (text.trim().split('\n')[0] || files[0].name).slice(0, 70), items: [], busy: false, updated: Date.now() };
      chats.set(c.id, c);
    }
    setOptions(c, b);
    push(c, { r: 'u', t: text, ...(files.length && { files }) });
    setBusy(c, true);
    if (kindOf(c.model) !== 'claude') { answerOwn(c, text + withFiles(files)); return json(res, 200, { id: c.id }); }
    const s = open(c);
    clearTimeout(s.idle);
    s.proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: text + withFiles(files) }] } }) + '\n');
    return json(res, 200, { id: c.id });
  }
  const get = req.method === 'GET', post = req.method === 'POST', q = url.searchParams;
  if (url.pathname === '/api/upload' && post) return upload(req, res, q.get('name'));
  if (url.pathname === '/api/file' && get) return sendFile(req, res, q.get('path') || '', q.has('view'));
  if (url.pathname === '/api/folder' && get) return json(res, 200, listFolder(q.get('path')));
  if (url.pathname === '/api/commands' && get) return json(res, 200, { commands, home: os.homedir() });
  if (url.pathname === '/api/ai' && get) return json(res, 200, await aiStatus());
  if (url.pathname === '/api/ai' && post) {
    const b = await body(req), next = {};
    if (typeof b.claude === 'boolean') next.claude = b.claude;
    if (typeof b.local === 'string') { next.local = b.local.trim() && cleanUrl(b.local); if (next.local) await listModels({ url: next.local }); }
    if (b.api === false) next.api = null;
    if (typeof b.model === 'string') next.model = b.model;
    if (typeof b.askAgain === 'string') next.allow = ai.allow.filter((r) => !r.startsWith(`${b.askAgain}: `));
    if (typeof b.removeServer === 'string') { const { [b.removeServer]: gone, ...servers } = ai.servers; next.servers = servers; next.allow = ai.allow.filter((r) => !r.startsWith(`${b.removeServer}: `)); mcp.close(b.removeServer); }
    saveAi(next);
    return json(res, 200, await aiStatus());
  }
  if (url.pathname === '/api/ai/server' && post) {
    const b = await body(req), add = readServers(b.name, String(b.config || ''));
    const use = await mcp.check(add); // so a mistake shows up now
    // a server that is replaced has to earn its "always allow" again
    saveAi({ servers: { ...ai.servers, ...Object.fromEntries(add) }, allow: ai.allow.filter((r) => !add.some(([n]) => r.startsWith(`${n}: `))) });
    use();
    return json(res, 200, await aiStatus());
  }
  if (url.pathname === '/api/ai/key' && post) {
    const b = await body(req), key = String(b.key || '').trim();
    if (!key || /[^\x21-\x7e]/.test(key)) return json(res, 400, { error: 'Paste the whole key.' });
    const api = { url: cleanUrl(b.url, true), key };
    await listModels(api); // so a wrong key shows up now
    saveAi({ api });
    return json(res, 200, await aiStatus());
  }
  if (url.pathname === '/api/settings' && get) return json(res, 200, getSettings());
  if (url.pathname === '/api/settings' && post) {
    const b = await body(req);
    if (b.server) await changeServer(claude(), childEnv(), b.server);
    else if (typeof b.raw === 'string') setRaw(b.raw, BACKUPS);
    else if (typeof b.memory === 'string') setMemory(b.memory, BACKUPS);
    else setSetting(b.key, b.value, BACKUPS);
    // chats that are not mid-reply pick the change up on their next message
    for (const id of [...live.keys()]) if (!chats.get(id)?.busy) stopProc(id);
    return json(res, 200, getSettings());
  }
  if (url.pathname === '/api/agents/send' && post) {
    const b = await body(req), files = attached(b.files), text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!text && !files.length) return json(res, 400, { error: 'Write a message first.' });
    if (text.length > 20_000) return json(res, 400, { error: 'That is too long to type into a terminal. Attach it as a file instead.' });
    await tellAgent(String(b.id), text + withFiles(files));
    return json(res, 200, {});
  }
  if (url.pathname === '/api/agents/keys' && post) { const b = await body(req); await agentKeys(String(b.id), b.keys); return json(res, 200, {}); }
  if (url.pathname === '/api/agents/screen' && get) return json(res, 200, { rows: await agentScreen(q.get('id') || '') });
  if (url.pathname === '/api/push' && get) return json(res, 200, phones.status());
  if (url.pathname === '/api/push' && post) { await phones.set(await body(req)); return json(res, 200, phones.status()); }
  if (url.pathname === '/api/apps' && get) return json(res, 200, { apps: await listApps() });
  if (url.pathname === '/api/apps' && post) { await openApp((await body(req)).id); return json(res, 200, {}); }

  const m = /^\/api\/chats\/([0-9a-f-]{36})(\/stop|\/answer|\/options)?$/.exec(url.pathname);
  const c = m && chats.get(m[1]);
  if (c && m[2] === '/answer' && post) { answer(c, await body(req)); return json(res, 200, {}); }
  if (c && m[2] === '/options' && post) {
    const b = await body(req);
    if (typeof b.title === 'string' && b.title.trim()) c.title = b.title.trim().slice(0, 70);
    if (c.busy && Object.keys(CHOICES).some((k) => b[k] && b[k] !== c[k])) return json(res, 409, { error: 'Wait for this reply to finish, or stop it first.' });
    setOptions(c, b); saveNow(c); toAll();
    return json(res, 200, {});
  }
  if (c && m[2] === '/stop' && post) {
    const s = live.get(c.id);
    if (s?.own) s.stop.abort();
    else if (s && c.busy) {
      s.stopping = true;
      s.proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } }) + '\n');
      setTimeout(() => { if (s.stopping && !s.dead) { stopProc(c.id); push(c, { r: 'note', t: 'Stopped.' }); setBusy(c, false); } }, 8000);
    }
    return json(res, 200, {});
  }
  if (c && !m[2] && req.method === 'DELETE') {
    stopProc(c.id); clearTimeout(saveTimers.get(c.id)); saveTimers.delete(c.id);
    chats.delete(c.id); fs.rmSync(fileOf(c.id), { force: true });
    for (const f of c.items.flatMap((x) => x.files || [])) fs.rmSync(path.dirname(f.path), { recursive: true, force: true });
    toAll();
    return json(res, 200, {});
  }
  return json(res, 404, { error: 'Not found.' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    const code = httpCode(e); if (!code) console.error(e);
    if (!res.headersSent) json(res, code || 500, { error: code ? e.message : 'Something broke on the PC.' });
  });
});
server.requestTimeout = 0; // large uploads over a phone connection take a while
server.listen(PORT, '127.0.0.1', () => console.log(`Housecall chats on port ${PORT}, data in ${DATA}`));

function quit() {
  for (const c of chats.values()) if (saveTimers.has(c.id)) saveNow(c);
  for (const id of [...live.keys()]) stopProc(id);
  mcp.closeAll();
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', quit); process.on('SIGTERM', quit);
