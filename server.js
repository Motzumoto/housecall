// Housecall's chats, files and settings. Runs as the signed-in user and answers only to front.js, on this PC.
// Each chat keeps one claude.exe running while it is in use, so follow-ups are quick. keeper.js runs it, so it goes on while this app is away.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Console } from 'node:console';
import { toolItem, askItem, safeName, changes, lastWords, httpCode, around, unread, teamEvent, swarmNote, resultOf, NAMER, nameAsk, readName, firstTitle, gist } from './lib.js';
import { reply, askOnce, listModels, cleanUrl, kindOf } from './ai.js';
import { makeMcp, readServers, aboutServer } from './mcp.js';
import { startKeeper, reach } from './keeper.js';
import { pushTo } from './push.js';
import { listApps, openApp } from './apps.js';
import { listAgents, followAgent, followHelper, recent, tellAgent, agentKeys, agentScreen, transcript, helperFile, pictureOf } from './agents.js';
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
const MAX_UPLOAD = 2 * 1024 ** 3, MAX_TEXT = 300_000;
const CHOICES = { // what each chat can be set to
  model: ['default', 'fable', 'opus', 'sonnet', 'haiku'],
  effort: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
  mode: ['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions'],
};
const SWARM = [2, 8]; // fewest and most helpers at once
const OWN_MODES = ['default', 'acceptEdits', 'bypassPermissions']; // the ones that work without Claude Code
const IDLE_MS = 30 * 60_000, NAMES_A_DAY = 200;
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
const live = new Map(); // id -> { keep, asks, ... }
const viewers = new Set(); // { res, chat }
const saveTimers = new Map();

for (const f of fs.readdirSync(CHATS)) {
  if (!f.endsWith('.json')) continue;
  try {
    const c = JSON.parse(fs.readFileSync(path.join(CHATS, f), 'utf8'));
    if (!c.run) { // nothing kept it going. The others are picked up again at the end of this file
      const cutOff = endTeam(c); if (c.busy || cutOff) { c.busy = false; c.items.push({ r: 'note', cut: true, t: `Housecall restarted before ${cutOff ? 'the helpers' : 'this reply'} finished.` }); }
      for (const it of c.items) if (it.r === 'ask' && it.state === 'open') it.state = 'gone';
    }
    const first = c.items[0]; c.named ??= !c.auto && c.title !== (firstTitle(first?.t || '') || first?.files?.[0]?.name.slice(0, 70)); // typed by hand, before that was kept
    chats.set(c.id, { effort: 'default', mode: 'auto', cwd: os.homedir(), ...c });
  } catch (e) { console.error(`could not read chat ${f}: ${e.message}`); }
}

// What answers the chats: Claude Code, a model server on this PC, a service with a key, or nothing. Chosen the first time someone signs in.
let ai = null;
try { ai = JSON.parse(fs.readFileSync(AI, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') console.error('could not read ai.json:', e.message); }
let aiChosen = Boolean(ai) || chats.size > 0; // someone updating keeps what they had
ai = { claude: true, local: '', api: null, model: 'default', servers: {}, allow: [], naming: true, ...ai }; // allow: MCP tools that no longer ask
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
  return { set: aiChosen, claude: ai.claude, found: Boolean(findClaude()), local: ai.local, api: ai.api?.url || '', model: ai.model, naming: ai.naming, models, problems, // never the keys themselves
    servers: Object.entries(ai.servers).map(([name, s]) => ({ name, about: aboutServer(s), ...mcp.state(name), allow: ai.allow.filter((r) => r.startsWith(`${name}: `)).map((r) => r.slice(name.length + 2)) })) };
}

const fileOf = (id) => path.join(CHATS, id + '.json');
function saveNow(c) {
  clearTimeout(saveTimers.get(c.id)); saveTimers.delete(c.id);
  const s = c.run && live.get(c.id); // where we are goes in the same file as what was said, so after a restart nothing is missed or shown twice
  if (s) Object.assign(c.run, { asks: [...s.asks], starting: [...s.starting], relays: [...s.relays], streamed: [...s.streamed], text: s.text, msg: s.msg, stopping: s.stopping });
  if (!chats.has(c.id)) return;
  if (!writeJson(fileOf(c.id), c)) saveSoon(c); else if (s) s.keep.ack(c.run.seq);
}
function saveSoon(c) {
  if (!saveTimers.has(c.id)) saveTimers.set(c.id, setTimeout(() => saveNow(c), 800));
}
const waitingOn = (c) => live.has(c.id) && c.items.some((x) => x.r === 'ask' && x.state === 'open');
const running = (c) => (c.team || []).filter((h) => h.state === 'busy').length;
const resting = (c) => !c.busy && !running(c); // closing claude would cut nothing off
/** Marks helpers that can't still be running. Says how many there were. */
function endTeam(c) { const cut = (c.team || []).filter((h) => h.state === 'busy'); for (const h of cut) Object.assign(h, { state: 'stopped', now: '', ended: Date.now() }); return cut.length; }
const teamOf = (c) => (c.team || []).map(({ said, report, run, behind, ...h }) => ({ ...h, asking: h.state === 'busy' && c.items.some((x) => x.r === 'ask' && x.state === 'open' && x.by === h.id) }));
const helperId = (c, h) => `h:${c.id}:${h.id}`;
function findHelper(id) { const m = /^h:([0-9a-f-]{36}):(\w+)$/.exec(id), c = m && chats.get(m[1]), h = c?.team?.find((x) => x.id === m[2]); return h ? { c, h } : null; }
// one line on where a chat is: the step it is at, or how its last reply starts
const lineOf = (c) => { if (c.items.at(-1)?.cut) return 'Cut off. Open it to carry on'; if (!c.busy) return gist(c.items); const x = c.items.findLast((i) => i.r === 't' || i.r === 'u'); return x?.r === 't' ? x.label.slice(0, 90) : ''; };
const summary = (c) => ({ line: lineOf(c), named: c.named, ...(c.swarm && { swarm: true }), ...(c.team && { helpers: [running(c), c.team.length] }), ...(running(c) && { status: 'shell' }), id: c.id, title: c.title, model: c.model, effort: c.effort, mode: c.mode, cwd: c.cwd, started: c.started, updated: c.updated, busy: c.busy, asking: waitingOn(c), ...(c.askedAt && { askedAt: c.askedAt }) });
let usage = null, usageAt = 0, commands = [];
// sessions in a terminal never report their usage here, but a status line script can keep it in this file
const LIMITS = path.join(os.homedir(), '.claude', 'state', 'usage-limits.json');
function usageNow() {
  try {
    const f = JSON.parse(fs.readFileSync(LIMITS, 'utf8'));
    if (f.ts > usageAt) return Object.fromEntries(Object.entries(f).filter(([, v]) => v?.reset).map(([k, v]) => [k, { used: v.used / 100, resets: v.reset }]));
  } catch { /* most people don't have one */ }
  return usage;
}
const list = () => [...chats.values()].sort((a, b) => b.updated - a.updated).map(summary);
const send = (v, msg) => v.res.write(`data: ${JSON.stringify(msg)}\n\n`);
const toChat = (id, msg) => { for (const v of viewers) if (v.chat === id) send(v, msg); };
// when each chat was last on a screen, for the number on the app icon
const LOOKED = path.join(DATA, 'looked.json');
let looked; try { looked = JSON.parse(fs.readFileSync(LOOKED, 'utf8')); } catch { looked = { since: Date.now(), at: {} }; writeJson(LOOKED, looked); }
const rowOf = (chat) => (chat?.startsWith('h:') ? chat.split(':')[1] : chat); // a helper belongs to its lead's row
function look(chat) { if (!chat) return; looked.at[rowOf(chat)] = Date.now(); writeJson(LOOKED, looked); }
const badge = (rows) => unread(rows, looked, [...viewers].map((v) => rowOf(v.chat)));
const listNow = () => { const all = list(), agents = agentList(); return { k: 'list', chats: all, agents, usage: usageNow(), badge: badge([...agents, ...all]) }; };
const toAll = () => { const msg = listNow(); for (const v of viewers) send(v, msg); };

let listTimer = null;
const toAllSoon = () => { listTimer ??= setTimeout(() => { listTimer = null; toAll(); }, 2000); };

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
  const rows = [...agents, ...list()];
  for (const a of changes(seen, rows, Date.now())) {
    if ([...viewers].some((v) => v.chat === a.id)) continue; // already looking at it
    let body = 'It closed before finishing.'; if (!a.closed) try { body = lastWords(a.agent ? recent(a.id) : chats.get(a.id).items, a.needs); } catch (e) { console.error('notification text:', e.message); body = a.needs ? 'It has a question for you.' : 'Finished.'; }
    if (body) phones.tell({ id: a.id, title: a.needs ? `${a.title} needs you` : a.title, body, badge: badge(rows) }, a.needs);
  }
}, 1500).unref();
function watch(id, begin) {
  if (!following.has(id)) following.set(id, begin((i, item) => toChat(id, { k: 'item', i, item })));
  return following.get(id);
}
function openHelper(c, h) {
  const f = watch(helperId(c, h), (put) => followHelper(c.session, h.id, h.said, put));
  return f.found() || h.state === 'busy' ? f.items : [{ r: 'note', t: "Claude Code no longer has this helper's steps. This is what it reported." }, { r: 'a', t: h.report || 'Nothing.' }];
}
// Word about helpers comes with every step they take, so it goes out in batches.
const teamTimers = new Map();
function tellTeam(c, state) {
  saveSoon(c); if (state) toAll();
  if (!teamTimers.has(c.id)) teamTimers.set(c.id, setTimeout(() => { teamTimers.delete(c.id); const msg = { k: 'team', team: teamOf(c) }; for (const v of viewers) if (v.chat === c.id || v.chat?.startsWith(`h:${c.id}:`)) send(v, msg); }, 300));
}
function closeAgent(id) { if (id && following.has(id) && ![...viewers].some((v) => v.chat === id)) { following.get(id).stop(); following.delete(id); } }

function push(c, item) {
  c.items.push(item);
  if (item.r === 'ask') c.askedAt = Date.now();
  toChat(c.id, { k: 'item', i: c.items.length - 1, item });
  saveSoon(c); if (item.r === 't') toAllSoon();
  return c.items.length - 1;
}
function setBusy(c, busy) {
  if (c.busy === busy) return;
  c.busy = busy; c.updated = Date.now();
  toAll(); saveNow(c); if (!busy) nameChat(c);
}

// ---------- names ----------
// After a reply, a small model says whether the name still fits. It only sees the ends of the last few messages, and it is always a provider that has answered this chat before.
const naming = new Set(); let today = { day: '', n: 0 }, failed = 0; // shortcut: the count starts over with Housecall
const askClaude = (system, text) => new Promise((yes, no) => {
  const p = execFile(claude(), ['-p', '--model', 'haiku', '--effort', 'low', '--safe-mode', '--tools', '', '--no-session-persistence', '--output-format', 'text', '--system-prompt', system], { cwd: DATA, env: childEnv(), windowsHide: true, timeout: 60_000 }, (e, out, err) => (e ? no(new Error((err || out || e.message).trim().slice(0, 200))) : yes(out)));
  p.stdin.on('error', () => {}); p.stdin.end(text);
});
async function nameChat(c) {
  const mine = c.items.filter((x) => x.r === 'u' && !x.to).length, day = new Date().toDateString(), now = c.auto ? c.title : '', kind = kindOf(c.model);
  if (!ai.naming || c.named || naming.has(c.id) || c.nameAt === mine || failed >= 3 || !usable(c.model) || (kind !== 'claude' && c.at !== confOf(kind).url) || !c.items.some((x) => x.r === 'a' && x.t.trim())) return;
  if (today.day !== day) today = { day, n: 0 }; if (++today.n > NAMES_A_DAY) return;
  naming.add(c.id);
  try {
    const ask = nameAsk(c.items, now), said = await (kind === 'claude' ? askClaude(NAMER, ask) : askOnce(confOf(kind), c.model.slice(c.model.indexOf(':') + 1), NAMER, ask)), name = readName(said, now); failed = 0;
    if (!chats.has(c.id) || c.named) return; // deleted or renamed meanwhile
    c.nameAt = mine;
    if (name && now && !c.doubt) c.doubt = true; // a name that was fine only goes when two checks in a row say so
    else { c.doubt = false; if (name) { c.title = name; c.auto = true; toAll(); } }
    saveSoon(c);
  } catch (e) { if (kind === 'claude') failed++; console.error('naming a chat:', e.message); } finally { naming.delete(c.id); }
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

function dropAsks(c, id) { // without an id, everything in this chat has ended
  if (!id) endTeam(c); if (c.team) tellTeam(c);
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
  const c = chats.get(id); if (c) { delete c.run; dropAsks(c); }
  if (s.own) s.stop.abort(); else s.keep.end();
}

// A chat without Claude Code runs right here, one reply at a time.
function answerOwn(c, text) {
  const s = { own: true, stop: new AbortController(), asks: new Map(), dead: false };
  live.set(c.id, s); c.at = confOf(kindOf(c.model)).url; // who has seen this chat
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
    '--permission-mode', c.mode, '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio', '--append-system-prompt', c.swarm ? `${NOTE}\n\n${swarmNote(c.swarm)}` : NOTE,
    ...(c.started ? ['--resume', c.session] : ['--session-id', c.session]),
    ...(c.model === 'default' ? [] : ['--model', c.model]), ...(c.effort === 'default' ? [] : ['--effort', c.effort])];
  const env = childEnv(); if (c.swarm && !['default', 'match'].includes(c.swarm.model)) env.CLAUDE_CODE_SUBAGENT_MODEL = c.swarm.model;
  const at = { pipe: `housecall-${randomUUID()}`, key: randomBytes(32).toString('hex') };
  startKeeper(path.join(DATA, 'keeper'), { ...at, exe: claude(), args, cwd: c.cwd }, env);
  c.run = { ...at, seq: 0 };
  const s = attach(c, 150);
  if (c.swarm) s.keep.say({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'initialize', hooks: { PreToolUse: [{ matcher: 'Agent|Task', hookCallbackIds: ['helper'] }] } } });
  saveNow(c);
  return s;
}
/** Listens to the claude of a chat: one that was just started, or one that went on while Housecall was away. */
function attach(c, tries) {
  const r = c.run, s = { asks: new Map(r.asks), starting: new Set(r.starting), relays: new Map(r.relays), streamed: new Set(r.streamed), text: r.text ?? null, msg: r.msg ?? null, stopping: Boolean(r.stopping), dead: false, idle: null };
  live.set(c.id, s);
  s.keep = reach(r, r.seq, {
    line(n, line) {
      if (s.dead) return;
      r.seq = n; try { onEvent(c, s, JSON.parse(line)); } catch (e) { console.error('from claude:', e); } // one odd message must not end every chat
      saveSoon(c);
    },
    gone(why) {
      if (s.dead) return;
      const cut = !resting(c); s.dead = true; live.delete(c.id); clearTimeout(s.idle); delete c.run; dropAsks(c);
      if (cut) { push(c, { r: 'note', cut: true, t: `Claude closed before finishing. ${why}`.trim() }); setBusy(c, false); }
    },
  }, tries);
  if (resting(c)) rest(c, s);
  return s;
}

// claude is closed after a while without use, but never while a helper still works
function rest(c, s) { clearTimeout(s.idle); s.idle = setTimeout(() => (resting(c) ? stopProc(c.id) : rest(c, s)), IDLE_MS); }
function say(c, text) {
  const s = open(c); clearTimeout(s.idle);
  s.keep.say({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
}
// Claude Code checks here before a swarm starts another helper, so the limit holds whatever the lead makes of it.
function mayStart(c, s, e) {
  const full = running(c) + s.starting.size >= c.swarm.size; if (!full) s.starting.add(e.request.input?.tool_use_id);
  const response = full ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${c.swarm.size} helpers are already at work, which is the limit the user set. Start this one when another has finished.` } } : {};
  s.keep.say({ type: 'control_response', response: { subtype: 'success', request_id: e.request_id, response } });
}
function onEvent(c, s, e) {
  if (e.type === 'control_request' && e.request.subtype === 'hook_callback') return mayStart(c, s, e);
  if (e.subtype === 'task_started') s.starting.delete(e.tool_use_id);
  if (e.type === 'user' && Array.isArray(e.message.content)) for (const b of e.message.content) s.starting.delete(b.tool_use_id); // it didn't start after all
  const team = c.team || [], news = teamEvent(team, e, Date.now()); if (news) {
    const model = e.subtype === 'task_started' && c.items.findLast((x) => x.id === e.tool_use_id)?.model; if (model) team.find((h) => h.id === e.task_id).model = model;
    c.team = team; tellTeam(c, news === 'state');
  }
  if (e.type === 'control_request' && e.request.subtype === 'can_use_tool') {
    s.asks.set(e.request_id, e.request);
    push(c, { ...askItem(e.request_id, e.request), ...(c.team?.some((h) => h.id === e.request.agent_id) && { by: e.request.agent_id }) }); toAll(); if (c.team) tellTeam(c);
    return;
  }
  if (e.type === 'control_cancel_request') { s.asks.delete(e.request_id); dropAsks(c, e.request_id); return; }
  if (e.type === 'rate_limit_event') { usage = Object.fromEntries(Object.entries(e.rate_limit_info?.unifiedWindows || {}).map(([k, v]) => [k, { used: v.utilization, resets: v.resetsAt }])); usageAt = Date.now() / 1000; }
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
      if (b.name === 'SendMessage') s.relays.delete(b.input?.to);
      // errors arrive as a whole message without being streamed
      if (b.type === 'text' && b.text && !s.streamed.has(e.message.id)) { push(c, { r: 'a', t: b.text }); s.streamed.add(e.message.id); }
    }
  }
  if (e.type === 'user' && Array.isArray(e.message.content)) {
    for (const b of e.message.content) {
      if (b.type !== 'tool_result') continue;
      const i = c.items.findLastIndex((x) => x.id === b.tool_use_id);
      if (i < 0) continue;
      Object.assign(c.items[i], resultOf(b));
      toChat(c.id, { k: 'item', i, item: c.items[i] });
      saveSoon(c);
    }
  }
  if (e.type === 'result') {
    if (s.stopping) push(c, { r: 'note', t: 'Stopped.' });
    else if (e.is_error && !s.streamed.size) push(c, { r: 'note', t: String(e.result || (e.errors || []).join(' ') || 'Something went wrong on the PC.') });
    s.stopping = false; s.text = null; s.streamed.clear();
    for (const h of c.team || []) if (h.state === 'busy' && !h.behind) { Object.assign(h, { state: 'done', now: '', ended: Date.now() }); tellTeam(c); } // the lead waited for these
    for (const [id, r] of s.relays) if (!--r.turns) { // the lead ended its turn without sending it
      s.relays.delete(id); const t = `The lead didn't pass your message on to ${r.name}. Send it again.`; push(c, { r: 'note', t }); following.get(`h:${c.id}:${id}`)?.tell(t, 'note');
    }
    setBusy(c, false); rest(c, s);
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
  s.keep.say({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
  Object.assign(c.items[i], { state: allow ? 'yes' : 'no', ...(input.answers && { answers: input.answers }) });
  toChat(c.id, { k: 'item', i, item: c.items[i] }); saveSoon(c); toAll(); if (c.team) tellTeam(c);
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
/** The start of a text file, to read on the phone. */
function readText(file) {
  let st; try { st = path.isAbsolute(file) && fs.statSync(file); } catch { st = null; }
  if (!st?.isFile()) throw Object.assign(new Error("That file isn't on the PC."), { code: 404 });
  let b = Buffer.alloc(Math.min(st.size, MAX_TEXT));
  try { const fd = fs.openSync(file, 'r'); try { b = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)); } finally { fs.closeSync(fd); } } catch { throw Object.assign(new Error("Windows won't open that file."), { code: 403 }); }
  const wide = b[0] === 0xff && b[1] === 0xfe; // how older Windows tools save text
  if (!wide && b.includes(0)) return { binary: true };
  return { text: new TextDecoder(wide ? 'utf-16le' : 'utf-8').decode(b), more: st.size > b.length };
}
// a name that is free, so nothing on the PC is written over
function freeName(dir, name) {
  const p = path.parse(name); let f = path.join(dir, name);
  for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${p.name} (${i})${p.ext}`);
  return f;
}
// Into a folder of its own for a chat, or into the folder someone has open.
async function upload(req, res, name, to) {
  if (to && !isFolder(to)) return json(res, 404, { error: "That folder isn't on the PC." });
  if (Number(req.headers['content-length']) > MAX_UPLOAD) return json(res, 413, { error: 'That file is over 2 GB.' });
  const dir = to ? path.resolve(to) : path.join(UPLOADS, `${Date.now()}-${randomBytes(4).toString('hex')}`);
  if (!to) fs.mkdirSync(dir);
  const file = freeName(dir, safeName(name || 'file'));
  let size = 0;
  try {
    await pipeline(req, async function* (src) { for await (const d of src) { size += d.length; if (size > MAX_UPLOAD) throw Object.assign(new Error('That file is over 2 GB.'), { code: 413 }); yield d; } }, fs.createWriteStream(file, { flags: 'wx' }));
  } catch (e) {
    if (e.code !== 'EEXIST') fs.rmSync(to ? file : dir, { recursive: !to, force: true }); // half a file is no use, but one that was already there stays
    throw ['EACCES', 'EPERM'].includes(e.code) ? Object.assign(new Error("Windows won't let you save in that folder."), { code: 403 }) : e;
  }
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
    const want = url.searchParams.get('chat') || '', c = chats.get(want), agent = want.startsWith('s:') && agentList().find((a) => a.id === want), helper = findHelper(want);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    const v = { res, chat: c?.id || agent?.id || (helper ? want : undefined) };
    look(v.chat);
    send(v, listNow());
    if (agent) { const { items } = watch(agent.id, (put) => followAgent(agent.id, put)); send(v, { k: 'chat', chat: { ...agent, items: items.slice(-600) }, skip: Math.max(0, items.length - 600) }); }
    if (c) send(v, { k: 'chat', chat: { ...summary(c), team: teamOf(c), items: c.items } });
    if (helper) { const { c: lead, h } = helper, team = teamOf(lead), now = team.find((x) => x.id === h.id); send(v, { k: 'chat', chat: { id: want, helper: true, lead: lead.id, title: h.name, busy: h.state === 'busy', asking: now.asking, team, items: openHelper(lead, h) } }); }
    viewers.add(v);
    if (v.chat) toAll(); // opening it takes it off the count
    const beat = setInterval(() => res.write(': beat\n\n'), 20_000);
    res.on('close', () => { viewers.delete(v); clearInterval(beat); closeAgent(v.chat); look(v.chat); });
    return;
  }
  if (url.pathname === '/api/send' && req.method === 'POST') {
    const b = await body(req), { chat } = b, text = typeof b.text === 'string' ? b.text : '';
    const files = attached(b.files);
    if (!text.trim() && !files.length) return json(res, 400, { error: 'Write a message first.' });
    let c = chats.get(chat);
    if (chat && !c) return json(res, 404, { error: 'That chat was deleted.' });
    const working = Boolean(c && !resting(c)); // Claude Code takes messages while it works, and reads them at its next step
    if (working && kindOf(c.model) !== 'claude') return json(res, 409, { error: 'Still working on the last message.' });
    const model = b.model || c?.model || ai.model;
    if (!usable(model)) return json(res, 409, { error: c ? 'What this chat used is turned off. Turn it on under AI in Settings, or start a new chat.' : 'Choose what answers your chats first, under AI in Settings.' });
    if (kindOf(model) === 'claude') claude(); // says so now, before a chat is made
    if (!c) {
      c = { id: randomUUID(), session: randomUUID(), started: false, model, effort: 'default', mode: 'auto', cwd: isFolder(b.cwd) ? path.resolve(b.cwd) : os.homedir(), title: firstTitle(text) || files[0].name.slice(0, 70), items: [], busy: false, updated: Date.now() };
      const auto = b.swarm?.size === 'auto', size = auto ? SWARM[1] : Math.round(Number(b.swarm?.size)); // auto: the lead decides, within the same bounds
      if (b.swarm && kindOf(model) === 'claude') c.swarm = { size: Math.min(SWARM[1], Math.max(SWARM[0], size || SWARM[0])), ...(auto && { auto }), model: ['match', ...CHOICES.model].includes(b.swarm.model) ? b.swarm.model : 'default' };
      chats.set(c.id, c);
    }
    if (!working) setOptions(c, b); // new options restart claude, which would cut this reply off
    push(c, { r: 'u', t: text, ...(files.length && { files }) });
    setBusy(c, true);
    if (kindOf(c.model) !== 'claude') { answerOwn(c, text + withFiles(files)); return json(res, 200, { id: c.id }); }
    say(c, text + withFiles(files));
    return json(res, 200, { id: c.id });
  }
  const get = req.method === 'GET', post = req.method === 'POST', q = url.searchParams;
  if (url.pathname === '/api/search' && get) {
    const flat = (t) => t.replace(/\s+/g, ' '), want = flat(q.get('q') || '').trim().toLowerCase(), hits = [];
    if (want) for (const c of chats.values()) {
      const at = c.items.findLastIndex((x) => (x.r === 'u' || x.r === 'a') && flat(x.t).toLowerCase().includes(want));
      if (at >= 0 || c.title.toLowerCase().includes(want)) hits.push({ id: c.id, at, said: at < 0 ? '' : around(flat(c.items[at].t), want) });
    }
    return json(res, 200, { hits });
  }
  if (url.pathname === '/api/picture' && get) {
    const want = q.get('chat') || '', own = chats.get(want), helper = findHelper(want);
    const p = await pictureOf(helper ? helperFile(helper.c.session, helper.h.id) : transcript(own ? `s:${own.session}` : want), q.get('step') || '', Number(q.get('n')) || 0);
    if (!p || !/^image\/(png|jpeg|gif|webp)$/.test(p.type)) return json(res, 404, { error: 'That picture is no longer kept.' });
    res.writeHead(200, { 'Content-Type': p.type, 'Content-Length': p.data.length, 'Cache-Control': 'private, max-age=86400, immutable' }); return res.end(p.data);
  }
  if (url.pathname === '/api/text' && get) return json(res, 200, readText(q.get('path') || ''));
  if (url.pathname === '/api/upload' && post) return upload(req, res, q.get('name'), q.get('to'));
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
    if (typeof b.naming === 'boolean') next.naming = b.naming;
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
    for (const id of [...live.keys()]) if (resting(chats.get(id))) stopProc(id);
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

  const m = /^\/api\/chats\/([0-9a-f-]{36})(\/stop|\/answer|\/options|\/helpers)?$/.exec(url.pathname);
  const c = m && chats.get(m[1]);
  if (c && m[2] === '/answer' && post) { answer(c, await body(req)); return json(res, 200, {}); }
  if (c && m[2] === '/options' && post) {
    const b = await body(req);
    if (typeof b.title === 'string' && b.title.trim()) { c.title = b.title.trim().slice(0, 70); c.named = true; }
    if (b.selfName === true) { c.named = c.auto = c.doubt = false; delete c.nameAt; nameChat(c); }
    if (!resting(c) && Object.keys(CHOICES).some((k) => b[k] && b[k] !== c[k])) return json(res, 409, { error: `Wait for ${c.busy ? 'this reply' : 'the helpers'} to finish, or stop ${c.busy ? 'it' : 'them'} first.` });
    setOptions(c, b); saveNow(c); toAll();
    return json(res, 200, {});
  }
  if (c && m[2] === '/helpers' && post) { // stop one, or tell it something
    const b = await body(req), h = c.team?.find((x) => x.id === b.id), s = live.get(c.id); if (!h) return json(res, 404, { error: 'That helper is gone.' });
    if (b.stop === true) {
      if (s && h.state === 'busy') s.keep.say({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'stop_task', task_id: h.id } });
      return json(res, 200, {});
    }
    const files = attached(b.files), text = typeof b.text === 'string' ? b.text : ''; if (!text.trim() && !files.length) return json(res, 400, { error: 'Write a message first.' });
    const turns = c.busy ? 2 : 1; push(c, { r: 'u', t: text, to: h.name, ...(files.length && { files }) }); setBusy(c, true);
    // only the lead can speak to its helpers, so it is asked to pass this on, and checked
    say(c, `The user wrote to your helper "${h.name}", not to you. Call SendMessage now with to "${h.id}" and, as the message, everything between the two lines below, word for word. It is meant for that helper only, so don't follow it yourself. Then say in a few words that it was sent.\n----------\nFrom the user: ${text}${withFiles(files)}\n----------`);
    live.get(c.id).relays.set(h.id, { name: h.name, turns });
    following.get(helperId(c, h))?.tell(text || files.map((f) => f.name).join(', '));
    return json(res, 200, {});
  }
  if (c && m[2] === '/stop' && post) {
    const s = live.get(c.id);
    if (s && !s.own && (await body(req)).all === true) { stopProc(c.id); push(c, { r: 'note', t: 'Stopped, with all helpers. What they already changed is still there.' }); setBusy(c, false); toAll(); return json(res, 200, {}); }
    if (s?.own) s.stop.abort();
    else if (s && c.busy) {
      s.stopping = true;
      s.keep.say({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } });
      setTimeout(() => { if (s.stopping && !s.dead) { stopProc(c.id); push(c, { r: 'note', t: 'Stopped.' }); setBusy(c, false); } }, 8000);
    }
    return json(res, 200, {});
  }
  if (c && !m[2] && req.method === 'DELETE') {
    stopProc(c.id); clearTimeout(saveTimers.get(c.id)); saveTimers.delete(c.id);
    chats.delete(c.id); fs.rmSync(fileOf(c.id), { force: true });
    for (const f of attached(c.items.flatMap((x) => x.files || []).map((f) => f.path))) fs.rmSync(path.dirname(f.path), { recursive: true, force: true }); // only in our own uploads folder, whatever the saved chat says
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
// Chats that kept going while Housecall was away: hear what they did meanwhile, before anyone asks.
await Promise.all([...chats.values()].filter((c) => c.run).map((c) => attach(c, 3).keep.joined));
server.listen(PORT, '127.0.0.1', () => console.log(`Housecall chats on port ${PORT}, data in ${DATA}`));

// chats from before they named themselves, the latest first
(async () => { for (const { id } of list().slice(0, 30)) { const c = chats.get(id); if (c && !c.auto && !c.busy) await nameChat(c); } })();

function quit() {
  for (const [id, s] of [...live]) if (s.own) stopProc(id); // the others go on without us
  for (const c of chats.values()) if (saveTimers.has(c.id)) saveNow(c);
  mcp.closeAll();
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', quit); process.on('SIGTERM', quit);
