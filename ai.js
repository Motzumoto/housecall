// Chats with a model other than Claude Code: one running on this PC (Ollama, LM Studio) or one behind an API key.
// Anything that speaks the OpenAI chat format works. The model gets five tools, and asks before it uses the ones that matter.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { toolItem, askItem } from './lib.js';

const MAX_OUT = 12_000, MAX_HISTORY = 200_000, MAX_STEPS = 40, RUN_MS = 120_000;
const refuse = (code, message) => Object.assign(new Error(message), { code });

const tool = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const text = (description) => ({ type: 'string', description }), file = text('Path of the file, full or relative to the working folder');
const TOOLS = [
  tool('List', 'List what is in a folder.', { file_path: text('Path of the folder') }, ['file_path']),
  tool('Read', 'Read a text file.', { file_path: file, start_line: { type: 'integer', description: 'First line to read, from 1' } }, ['file_path']),
  tool('Write', 'Create a file, or replace everything in it.', { file_path: file, content: text('The whole new content') }, ['file_path', 'content']),
  tool('Edit', 'Replace one piece of text in a file.', { file_path: file, old_string: text('Text that is in the file exactly once'), new_string: text('What to put there') }, ['file_path', 'old_string', 'new_string']),
  tool('Run', 'Run a Windows PowerShell command and get its output.', { command: text('The command') }, ['command']),
];
const NEEDS = Object.fromEntries(TOOLS.map((t) => [t.function.name, t.function.parameters.required]));
const SYSTEM = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'); // by full path, so a program of the same name in a chat's folder is never used

/** Only what a tool takes. Anything extra could change what the approval card shows. */
export function onlyOwn(name, a) {
  const takes = TOOLS.find((t) => t.function.name === name)?.function.parameters.properties || {};
  return Object.fromEntries(Object.keys(takes).filter((k) => Object.hasOwn(a, k)).map((k) => [k, a[k]]));
}

/** 'claude', 'local' or 'api', from a chat's model. */
export const kindOf = (model) => /^(local|api):/.exec(model || '')?.[1] || 'claude';

/** Checks an address someone typed. Keys only travel over https, or to this PC. */
export function cleanUrl(raw, withKey) {
  let u; try { u = new URL(String(raw).trim()); } catch { throw refuse(400, 'That address is not complete. It should look like http://127.0.0.1:11434/v1.'); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw refuse(400, 'Use an http or https address.');
  if (withKey && u.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw refuse(400, 'Use an https address, so the key is not sent in the open.');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

/** Is this file inside the chat's folder, and not somewhere that holds secrets or starts programs? */
export function ordinary(dir, target) {
  const within = (a, b) => { const r = path.relative(a, b); return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r)) ? r : null; };
  const secret = /(^|[\\/])(\.[^\\/]+|AppData|(Windows)?PowerShell)([\\/]|$)/i;
  const plain = within(path.resolve(dir), target);
  if (plain === null || secret.test(plain)) return false; // decided before the disk or network is touched
  try {
    let at = target, rest = '';
    // lstat, so a link to nowhere counts as there and then fails below
    while (!fs.lstatSync(at, { throwIfNoEntry: false })) { rest = path.join(path.basename(at), rest); at = path.dirname(at); }
    const real = within(fs.realpathSync.native(dir), path.join(fs.realpathSync.native(at), rest)); // follows links
    return real !== null && !secret.test(real);
  } catch { return false; }
}

/** Does this step need a yes first? */
export function mustAsk(mode, name, dir, target) {
  if (mode === 'bypassPermissions') return false;
  if (name === 'List' || name === 'Read') return !ordinary(dir, target);
  return !(mode === 'acceptEdits' && (name === 'Write' || name === 'Edit') && ordinary(dir, target));
}

/** The history to send: every tool call answered, even after a stop or a crash, and the oldest turns left out once it is long. */
export function history(msgs) {
  const out = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]; if (m.role === 'tool') continue;
    out.push(m);
    if (!m.tool_calls) continue;
    const got = []; for (let j = i + 1; msgs[j]?.role === 'tool'; j++) got.push(msgs[j]);
    for (const c of m.tool_calls) out.push(got.find((g) => g.tool_call_id === c.id) || { role: 'tool', tool_call_id: c.id, content: 'Stopped before this ran.' });
  }
  // shortcut: counts characters, not tokens. Ask the server for its real limit if chats run into it.
  const starts = out.flatMap((m, i) => (m.role === 'user' ? [i] : []));
  let left = JSON.stringify(out).length, from = 0;
  for (const s of starts.slice(1)) { if (left <= MAX_HISTORY) break; left -= JSON.stringify(out.slice(from, s)).length; from = s; }
  return out.slice(from);
}

/** Adds one streamed piece of a tool call. Some servers number every call 0, so a new id also starts a new call. */
export function addCall(calls, d) {
  let c = d.id ? calls.find((x) => x.id === d.id) : calls.findLast((x) => x.at === (d.index ?? 0));
  if (!c) { c = { at: d.index ?? 0, id: d.id || `call_${Date.now().toString(36)}_${calls.length}`, name: '', args: '' }; calls.push(c); }
  if (d.function?.name) c.name ||= d.function.name;
  const a = d.function?.arguments; if (a) c.args += typeof a === 'string' ? a : JSON.stringify(a);
}

const headers = (conf) => ({ 'Content-Type': 'application/json', ...(conf.key && { Authorization: `Bearer ${conf.key}` }), ...(conf.key && /^https:\/\/api\.anthropic\.com\//.test(conf.url) && { 'x-api-key': conf.key, 'anthropic-version': '2023-06-01' }) });
const place = (conf) => new URL(conf.url).host;
async function problem(r, conf) {
  const raw = await r.text().catch(() => ''); let said = ''; try { const e = JSON.parse(raw); said = e.error?.message || e.error || e.message || ''; } catch { /* not json */ }
  if (r.status === 401 || r.status === 403) return `${place(conf)} did not accept the key.`;
  return `${place(conf)} answered with an error${said ? `: ${String(said).slice(0, 300)}` : ` (${r.status}).`}`;
}

/** The names of the models a server offers. */
export async function listModels(conf, ms = 8000) {
  let r; try { r = await fetch(`${conf.url}/models`, { headers: headers(conf), signal: AbortSignal.timeout(ms) }); } catch { throw refuse(409, conf.key ? `Can't reach ${place(conf)}.` : `Nothing answered at ${place(conf)}. Start your model server, then try again.`); }
  if (!r.ok) throw refuse(409, await problem(r, conf));
  const d = await r.json().catch(() => null), all = d?.data || d?.models;
  if (!Array.isArray(all)) throw refuse(409, `${place(conf)} doesn't answer like a model server. The address often ends in /v1.`);
  return all.map((m) => String(m.id || m.name || '')).filter((x) => x && x.length <= 200).sort((a, b) => a.localeCompare(b));
}

const cut = (s) => (s.length > MAX_OUT ? `${s.slice(0, MAX_OUT)}\n[cut here, ${s.length - MAX_OUT} more characters]` : s);
function run(command, cwd, signal) {
  return new Promise((done) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^HOUSECALL/i.test(k)));
    const line = `$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;${command}`;
    const p = spawn(path.join(SYSTEM, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(line, 'utf16le').toString('base64')], { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', over = false;
    const end = (ok, extra = '') => { if (over) return; over = true; clearTimeout(timer); signal.removeEventListener('abort', stop); done({ ok, out: cut(out.trim()) + extra || 'Done, with no output.' }); };
    const kill = () => spawn(path.join(SYSTEM, 'taskkill.exe'), ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => p.kill());
    const stop = () => { kill(); end(false, '\n[stopped]'); };
    const timer = setTimeout(() => { kill(); end(false, `\n[stopped after ${RUN_MS / 1000} seconds]`); }, RUN_MS);
    signal.addEventListener('abort', stop);
    for (const s of [p.stdout, p.stderr]) { s.setEncoding('utf8'); s.on('data', (d) => { if (out.length < 1e6) out += d; }); }
    p.on('error', (e) => end(false, e.message));
    p.on('close', (code) => end(code === 0, code ? `\n[exit code ${code}]` : ''));
  });
}
async function use(name, a, target, cwd, signal) {
  if (name === 'Run') return run(a.command, cwd, signal);
  if (name === 'List') { const all = fs.readdirSync(target, { withFileTypes: true }); return { ok: true, out: cut(all.map((f) => f.name + (f.isDirectory() ? '\\' : '')).join('\n')) || 'The folder is empty.' }; }
  if (name === 'Write') { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, a.content); return { ok: true, out: 'Saved.' }; }
  if (fs.statSync(target).size > 20e6) throw new Error('That file is too big to open here.');
  const now = fs.readFileSync(target, 'utf8');
  if (/[\0\ufffd]/.test(now)) throw new Error('That is not a plain UTF-8 text file.'); // saving it again would garble it
  if (name === 'Read') return { ok: true, out: cut(now.split('\n').slice(Math.max(0, (Number(a.start_line) || 1) - 1)).join('\n')) || 'Nothing there.' };
  const parts = now.split(a.old_string);
  if (!a.old_string || parts.length !== 2) throw new Error(parts.length > 2 ? 'That text is in the file more than once. Include more of what is around it.' : 'That text is not in the file.');
  fs.writeFileSync(target, parts.join(a.new_string));
  return { ok: true, out: 'Saved.' };
}

const plain = new Set(); // models that turned out to have no tool support
async function ask(conf, model, messages, signal, onText, extra) {
  const who = `${conf.url} ${model}`, tools = extra && !plain.has(who);
  let r;
  // shortcut: fetch gives up when nothing arrives for 5 minutes. Use node:http if a slow PC needs longer to load a model.
  try { r = await fetch(`${conf.url}/chat/completions`, { method: 'POST', headers: headers(conf), signal, body: JSON.stringify({ model, messages, stream: true, ...(tools && { tools: [...TOOLS, ...extra] }) }) }); } catch (e) { if (signal.aborted) throw e; throw new Error(conf.key ? `Can't reach ${place(conf)}.` : `Nothing answered at ${place(conf)}. Is your model server running?`); }
  if (!r.ok) {
    const why = await problem(r, conf);
    if (tools && r.status === 400 && /tool/i.test(why)) { plain.add(who); return ask(conf, model, messages, signal, onText, extra); }
    throw new Error(why);
  }
  const calls = [], read = new TextDecoder(); let buf = '', said = '';
  const take = (line) => {
    if (!line.startsWith('data:') || line.includes('[DONE]')) return;
    let e; try { e = JSON.parse(line.slice(5)); } catch { return; }
    if (e.error) throw new Error(`${place(conf)} stopped: ${String(e.error.message || e.error).slice(0, 300)}`);
    const d = e.choices?.[0]?.delta; if (!d) return;
    if (d.content) { said += d.content; onText(d.content); }
    for (const c of d.tool_calls || []) addCall(calls, c);
  };
  for await (const b of r.body) { buf += read.decode(b, { stream: true }); for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); take(line); } }
  take(buf.trim());
  return { said, calls };
}

/** One short answer, without tools or history. */
export const askOnce = async (conf, model, system, text) => (await ask(conf, model, [{ role: 'system', content: system }, { role: 'user', content: text }], AbortSignal.timeout(120_000), () => {}, null)).said;

/** Answers the last message of a chat. `on` is how server.js shows and saves what happens. */
export async function reply(c, conf, s, on) {
  const signal = s.stop.signal, model = c.model.slice(c.model.indexOf(':') + 1);
  const system = `You are a helpful assistant on the user's Windows PC. The user reads this in a small web chat, usually on a phone, so keep replies short. Working folder: ${c.cwd}. Today is ${new Date().toDateString()}. Use tools only when the request needs this PC. To hand over a file, write its full Windows path in backticks.`;
  const more = await on.mcp.tools(), extra = [...more.map.values()].map((t) => t.spec); signal.throwIfAborted();
  for (const p of more.problems) on.push({ r: 'note', t: p });
  for (let step = 0; step < MAX_STEPS; step++) {
    let at = null; const parse = (t) => { try { return Object(JSON.parse(t || '{}')); } catch { return null; } };
    const { said, calls } = await ask(conf, model, [{ role: 'system', content: system }, ...history(c.msgs)], signal, (d) => { if (at === null) { if (!d.trim()) return; at = on.push({ r: 'a', t: '' }); } on.text(at, d); }, extra);
    c.msgs.push({ role: 'assistant', content: said, ...(calls.length && { tool_calls: calls.map((x) => ({ id: x.id, type: 'function', function: { name: x.name, arguments: parse(x.args) ? x.args || '{}' : '{}' } })) }) });
    if (!calls.length) { if (!said.trim()) on.push({ r: 'note', t: 'The model sent an empty reply.' }); return; }
    for (const call of calls) {
      const raw = parse(call.args), mcp = more.map.get(call.name), a = raw && (mcp ? raw : onlyOwn(call.name, raw)); let res;
      const need = NEEDS[call.name], good = mcp ? a && !Array.isArray(a) : need && a && need.every((k) => typeof a[k] === 'string');
      const i = on.push(toolItem({ id: call.id, name: call.name || 'Unknown tool', input: a || {} }));
      if (!good) {
        res = { ok: false, out: mcp ? 'Send the arguments as a JSON object.' : need ? `Send ${need.join(' and ')} as text.` : 'There is no tool with that name.' };
      } else {
        const rule = mcp && `${mcp.server}: ${mcp.tool}`, target = mcp || a.file_path === undefined ? '' : path.resolve(c.cwd, a.file_path);
        if (target) a.file_path = target; // what gets approved is exactly what gets used
        let yes = { allow: true };
        if (mcp ? c.mode !== 'bypassPermissions' && !on.mcp.allowed(rule) : mustAsk(c.mode, call.name, c.cwd, target)) yes = await on.ask(askItem(`ask_${call.id}`, { tool_name: call.name, input: a, ...(mcp && { permission_suggestions: [{ rules: [{ toolName: rule }] }] }) }));
        signal.throwIfAborted();
        if (yes.allow) try { res = mcp ? await on.mcp.call(mcp.server, mcp.tool, a, signal) : await use(call.name, a, target, c.cwd, signal); res.out = cut(res.out) || 'Done, with no output.'; } catch (e) { res = { ok: false, out: e.message }; }
        else res = { ok: false, out: yes.note ? `The user said no: ${yes.note}` : 'The user said no.' };
      }
      c.msgs.push({ role: 'tool', tool_call_id: call.id, content: res.out });
      on.done(i, { ok: res.ok, out: res.out.slice(0, 4000) });
      signal.throwIfAborted();
    }
  }
  on.push({ r: 'note', t: `Stopped after ${MAX_STEPS} steps. Send a message to carry on.` });
}
