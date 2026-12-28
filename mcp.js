// MCP servers for the chats that don't use Claude Code (it brings its own). A server starts when a chat first needs it and closes after a while.
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const START_MS = 90_000, CALL_MS = 120_000, IDLE_MS = 10 * 60_000, RETRY_MS = 5 * 60_000, MAX_TOOLS = 100;
const refuse = (message) => Object.assign(new Error(message), { code: 400 });
const texts = (o) => o === undefined || (o && typeof o === 'object' && !Array.isArray(o) && Object.values(o).every((v) => typeof v === 'string'));

/** Reads what someone pasted: one server's settings, or the whole block a server's README gives. */
export function readServers(name, raw) {
  let d; try { d = JSON.parse(raw); } catch (e) { throw refuse(`That is not valid JSON. ${e.message}`); }
  const block = d?.mcpServers || d?.servers, all = block && typeof block === 'object' ? Object.entries(block) : [[String(name || '').trim(), d]];
  if (!all.length) throw refuse('There is no server in that.');
  return all.map(([n, s]) => {
    if (!/^[\w][\w .-]{0,39}$/.test(n)) throw refuse('Give it a short name with letters and numbers.');
    if (typeof s?.url === 'string') {
      let u; try { u = new URL(s.url); } catch { throw refuse('That address is not complete.'); }
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw refuse('Use an http or https address.');
      if (!texts(s.headers)) throw refuse('Headers must be text.');
      if ((s.headers || u.search) && u.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw refuse('Use an https address, so keys in the headers or the address are not sent in the open.');
      return [n, { url: u.href, ...(s.headers && { headers: s.headers }) }];
    }
    if (typeof s?.command !== 'string' || !s.command.trim()) throw refuse('It needs a "command" or a "url".');
    if (s.args !== undefined && !(Array.isArray(s.args) && s.args.every((a) => typeof a === 'string'))) throw refuse('"args" must be a list of texts.');
    if (!texts(s.env)) throw refuse('"env" must hold texts.');
    return [n, { command: s.command, args: s.args || [], ...(s.env && { env: s.env }) }];
  });
}
/** What can be shown about a server. Settings can hold keys, so nothing more than this leaves the PC. */
export const aboutServer = (s) => (s.url ? new URL(s.url).host : path.basename(s.command));

/** Takes a server's own keys out of what it said, since that ends up on the page and in the chat.
 * Error messages lose every setting. Tool results only lose what is clearly a key, since the model needs paths and plain words.
 * A backup, not a wall: whoever sees the page can already open the file these are kept in. */
export function hideKeys(said, s, all = true) {
  const args = s.args || [], secret = /key|token|secret|pass|pwd|\bpat\b|_pat\b|auth|cookie|session|dsn|credential/i, found = [];
  const address = (t) => { try { const u = new URL(t); found.push(u.username, u.password, ...u.searchParams.values(), ...u.search.slice(1).split('&').map((x) => x.slice(x.indexOf('=') + 1)), ...u.pathname.split('/').filter((x) => x.length >= 20)); for (const x of [u.username, u.password]) found.push(decodeURIComponent(x)); } catch { /* not an address */ } };
  for (const v of Object.values(s.headers || {})) found.push(v, ...v.split(/\s+/));
  for (const [k, v] of Object.entries(s.env || {})) { if (all || secret.test(k)) found.push(v); address(v); }
  if (s.url) address(s.url);
  args.forEach((a, i) => {
    const flag = /^--?([\w-]+)(?:=(.*))?$/s.exec(a), before = /^--?([\w-]+)$/.exec(args[i - 1] || '');
    if (flag) { if (flag[2] && (all || secret.test(flag[1]))) found.push(flag[2]); address(flag[2]); return; }
    if ((before && (secret.test(before[1]) || (all && before[1] !== 'y' && before[1] !== 'yes'))) || /^[^\s\\/@.]{12,}$/.test(a)) found.push(a);
    const pair = /^([\w-]+)(?:=|:\s*)(.+)$/s.exec(a); // docker's -e NAME=value, and headers
    if (pair && !/^https?$/.test(pair[1]) && (all || secret.test(pair[1]))) found.push(pair[2], ...pair[2].split(/\s+/));
    address(a);
  });
  return [...new Set(found)].filter((k) => k && k.length >= 4).sort((a, b) => b.length - a.length).reduce((t, k) => t.replaceAll(k, '[hidden]').replaceAll(encodeURIComponent(k), '[hidden]'), said);
}

/** Names the model can call, each leading back to its server and tool. */
export function nameTools(found) {
  const clean = (t) => t.replace(/[^\w-]+/g, '_'), out = new Map();
  for (const [server, tools] of found) for (const t of tools) {
    if (out.size >= MAX_TOOLS) return out;
    const base = `mcp__${clean(server)}__${clean(t.name)}`.slice(0, 60); let name = base;
    for (let n = 2; out.has(name); n++) name = `${base}_${n}`;
    const { $schema, ...parameters } = t.inputSchema || {};
    out.set(name, { server, tool: t.name, spec: { type: 'function', function: { name, description: String(t.description || t.title || t.name).slice(0, 1000), parameters: { ...parameters, type: 'object', properties: parameters.properties || {} } } } });
  }
  return out;
}

// folder: where servers start. It has to be one that chats can't write to, or a fake npx there would run in place of the real one.
export function makeMcp(servers, folder) { // servers() gives { name: settings }
  fs.mkdirSync(folder, { recursive: true });
  const open = new Map(), failed = new Map(); let idle = null;

  function close(name) { const c = open.get(name); open.delete(name); failed.delete(name); if (c) end(c); }
  function end(c) {
    // npx and friends start the real server as a child, so end the whole tree
    if (c.wire.pid) spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(c.wire.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    c.client.close().catch(() => {});
  }
  function start(name, conf) {
    const client = new Client({ name: 'housecall', version: '1' }, { versionNegotiation: { mode: 'auto' } }); let said = '';
    const wire = conf.url ? new StreamableHTTPClientTransport(new URL(conf.url), { requestInit: { headers: conf.headers || {} } }) : new StdioClientTransport({ command: conf.command, args: conf.args, env: conf.env, cwd: folder, stderr: 'pipe' });
    wire.stderr?.on('data', (d) => { said += d; if (said.length > 65536) said = said.slice(-32768).replace(/^\S*/, ''); }); // hidden first, shortened after
    const c = { client, wire, conf, tools: null };
    let timer; const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('It took too long to start.')), START_MS); });
    c.ready = Promise.race([late, (async () => {
      await client.connect(wire);
      const tools = []; let cursor; do { const r = await client.listTools(cursor ? { cursor } : undefined); tools.push(...r.tools); cursor = r.nextCursor; } while (cursor && tools.length < 500);
      c.tools = tools;
    })()]).catch((e) => {
      if (open.get(name) === c) open.delete(name); end(c);
      const why = /401|unauthorized/i.test(e.message) ? 'It wants a sign-in. Housecall can only send a key you put in "headers".' : e.code === 'ENOENT' || /is not recognized/.test(said) ? `${conf.command} isn't on this PC.` : said.trim() ? `It stopped: ${said.trim().split('\n').at(-1)}` : `${e.message}.`.replace('..', '.');
      throw Object.assign(new Error(hideKeys(why, conf).slice(0, 400)), { code: 409 });
    }).finally(() => clearTimeout(timer));
    client.onclose = () => { if (open.get(name) === c) open.delete(name); };
    return c;
  }
  const get = (name) => { if (!open.has(name)) open.set(name, start(name, servers()[name])); return open.get(name); };
  function used() { clearTimeout(idle); idle = setTimeout(() => { for (const n of [...open.keys()]) close(n); }, IDLE_MS); idle.unref(); }

  return {
    close,
    closeAll() { for (const n of [...open.keys()]) close(n); },
    /** Tries settings off to the side, so chats keep the old server and its rules until the new one is saved. Gives back what puts them in use. */
    async check(add) {
      const all = add.map(([name, conf]) => [name, start(name, conf)]), bad = (await Promise.allSettled(all.map(([, c]) => c.ready))).find((r) => r.status === 'rejected');
      if (bad) { for (const [, c] of all) end(c); throw bad.reason; }
      return () => { for (const [name, c] of all) { close(name); open.set(name, c); } used(); };
    },
    state: (name) => ({ tools: open.get(name)?.tools?.length ?? null, problem: failed.get(name)?.why || '' }),
    /** Every tool there is now. A server that doesn't start is left out, and tried again later. */
    async tools() {
      const found = [], problems = [];
      await Promise.all(Object.keys(servers()).map(async (name) => {
        const f = failed.get(name); if (f && f.until > Date.now()) return;
        try { const c = get(name); await c.ready; found.push([name, c.tools]); failed.delete(name); } catch (e) { failed.set(name, { why: e.message, until: Date.now() + RETRY_MS }); problems.push(`${name} didn't start. ${e.message}`); }
      }));
      used();
      return { map: nameTools(found.sort((a, b) => a[0].localeCompare(b[0]))), problems };
    },
    async call(name, tool, args, signal) {
      used();
      const c = get(name); await c.ready;
      const r = await c.client.callTool({ name: tool, arguments: args }, { signal, timeout: CALL_MS }).catch((e) => { throw new Error(hideKeys(e.message, c.conf).slice(0, 400)); });
      used();
      const out = (r.content || []).map((x) => x.text ?? x.resource?.text ?? `[${x.type}]`).join('\n') || (r.structuredContent ? JSON.stringify(r.structuredContent) : '');
      return { ok: !r.isError, out: hideKeys(out, c.conf, false) };
    },
  };
}
