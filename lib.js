// Small pure helpers, kept apart so test.js can check them.
const plain = (a) => String(a || '').replace(/^::ffff:/, '');
export const isLoopback = (a) => /^127\./.test(plain(a)) || a === '::1';

// Home network and router VPN ranges only. Hamachi (25/8) is left out on purpose, and Tailscale has a switch of its own.
export function isHomeAddress(a) {
  const ip = plain(a);
  if (isLoopback(a)) return true;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
  const [x, y] = ip.split('.').map(Number);
  return x === 10 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31);
}

// Tailscale gives every device an address in 100.64.0.0/10.
export function isTailscale(a) {
  const m = /^100\.(\d+)\.\d+\.\d+$/.exec(plain(a));
  return Boolean(m) && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}

export function hostAllowed(host, port, pcName, tailscale = false) {
  const m = /^([^:]+):(\d+)$/.exec(host || '');
  if (!m || Number(m[2]) !== port) return false;
  const h = m[1].toLowerCase(), pc = pcName.toLowerCase();
  return h === 'localhost' || h === pc || h === `${pc}.local` || isHomeAddress(h) || (tailscale && (isTailscale(h) || /^[a-z\d-]+\.[a-z\d-]+\.ts\.net$/.test(h)));
}

const base = (p) => String(p).split(/[\\/]/).pop();
const VERBS = { Read: 'Read', List: 'Looked in', Edit: 'Edited', Write: 'Wrote', NotebookEdit: 'Edited', Grep: 'Searched for', Glob: 'Looked for', WebSearch: 'Searched the web for', WebFetch: 'Opened', Skill: 'Used', Agent: 'Asked a helper to', Task: 'Asked a helper to' };

// Turns a tool call into the one line shown in the chat, plus the detail behind it.
export function toolItem({ id, name, input = {} }) {
  const what = input.file_path ? base(input.file_path) : input.description || input.pattern || input.query || input.url || input.skill || input.command || input.questions?.[0]?.question || '';
  if (name.startsWith('mcp__')) { // the real name first: the rest is whatever the model wrote
    const real = name.slice(5).replace(/_+/g, ' ');
    return { r: 't', id, name, label: (what ? `${real}: ${what}` : real).slice(0, 160), detail: JSON.stringify(input, null, 1).slice(0, 2000), ok: null, out: '' };
  }
  const label = VERBS[name] ? `${VERBS[name]} ${what}` : what || name.replace(/_+/g, ' ');
  const detail = input.command || input.file_path || input.url || JSON.stringify(input, null, 1);
  return { r: 't', id, name, label: label.trim().slice(0, 160), detail: String(detail).slice(0, 2000), ok: null, out: '' };
}

// Does a value match a setting's published type?
export function fits(s, v) {
  if (s.options && !s.options.includes(v)) return false;
  switch (s.type) {
    case 'boolean': case 'string': return typeof v === s.type;
    case 'integer': return Number.isInteger(v);
    case 'number': return Number.isFinite(v);
    case 'array': return Array.isArray(v);
    case 'object': return typeof v === 'object' && v !== null && !Array.isArray(v);
    default: return true;
  }
}

// A request from Claude that waits for the person: a permission, a plan, or questions.
export function askItem(id, r) {
  const { label } = toolItem({ id, name: r.tool_name, input: r.input });
  const detail = (!r.tool_name.startsWith('mcp__') && r.input.command) || JSON.stringify(r.input, null, 1); // never shortened: it is what gets approved
  const it = { r: 'ask', id, state: 'open', tool: r.tool_name, title: label, detail };
  if (r.tool_name === 'AskUserQuestion') Object.assign(it, { kind: 'questions', questions: r.input.questions || [] });
  else if (r.tool_name === 'ExitPlanMode') Object.assign(it, { kind: 'plan', title: 'Plan ready', detail: String(r.input.plan || '') });
  else Object.assign(it, { kind: 'tool', always: (r.permission_suggestions || []).flatMap((x) => (x.rules || []).map((y) => `${y.toolName}${y.ruleContent ? `: ${y.ruleContent}` : ''}`)) });
  return it;
}

// Keeps a file name Windows will accept, whatever the phone sends.
export const safeName = (n) => (String(n).split(/[\\/]/).pop().replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+|[. ]+$/g, '').replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '_$1').slice(-120) || 'file');

// One transcript line from a terminal session, as the items the page shows. "done" closes an earlier step.
export function readEntry(e) {
  if (!['user', 'assistant'].includes(e.type) || e.isSidechain || !e.message) return []; // the file also keeps internal copies under other types
  const c = e.message.content, blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : c || [], out = [];
  for (const b of blocks) {
    if (e.type === 'assistant') {
      if (b.type === 'text' && b.text.trim()) out.push({ r: 'a', t: b.text });
      if (b.type === 'tool_use') out.push(toolItem(b));
      continue;
    }
    if (b.type === 'tool_result') { const t = typeof b.content === 'string' ? b.content : (b.content || []).map((x) => x.text || `[${x.type}]`).join('\n'); out.push({ r: 'done', id: b.tool_use_id, ok: !b.is_error, out: t.slice(0, 4000) }); continue; }
    if (b.type !== 'text') continue;
    if (e.origin?.kind === 'peer') { out.push({ r: 'peer', from: e.origin.name || 'Another session', t: String(e.origin.body || '') }); continue; }
    if (e.isMeta || e.origin?.kind === 'task-notification') continue;
    let t = b.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
    const cmd = /<command-name>([^<]*)<\/command-name>/.exec(t);
    if (cmd) t = `${cmd[1]} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1] || ''}`;
    t = t.replace(/<\/?pasted_content[^>]*>/g, '').trim();
    if (!t || t.startsWith('<task-notification>')) continue;
    if (/^\[Request interrupted/.test(t)) out.push({ r: 'note', t: 'Stopped.' });
    else if (/^<(local-command|bash-)/.test(t)) { const x = t.replace(/<[^>]*>/g, '').replace(/\x1b\[[0-9;]*m/g, '').trim(); if (x) out.push({ r: 'note', t: x.slice(0, 1500) }); } else if (e.isCompactSummary || t.startsWith('This session is being continued from a previous conversation')) out.push({ r: 'note', t: 'The conversation got long, so earlier parts were summarized here.' });
    else out.push({ r: 'u', t });
  }
  return out;
}

// Which chats and sessions just finished or started waiting on the user. `seen` carries what was known between calls.
// A short wait first, so a session that pauses between two steps does not count as finished.
export function changes(seen, all, now) {
  const out = [];
  for (const a of all) {
    const state = a.asking ? 'needs' : a.busy ? 'busy' : a.status === 'shell' ? 'shell' : 'done', was = seen.get(a.id);
    if (!was) { seen.set(a.id, { state, since: now, told: state !== 'needs' }); continue; }
    if (was.state !== state) seen.set(a.id, { state, since: now, told: state === 'busy' || state === 'shell' });
    const s = seen.get(a.id);
    if (!s.told && now - s.since >= (state === 'needs' ? 1500 : 8000)) { s.told = true; out.push({ ...a, needs: state === 'needs' }); }
  }
  for (const [id, s] of seen) {
    const a = all.find((x) => x.id === id);
    if (a) { s.last = a; s.gone = 0; continue; }
    s.gone ||= now; // its file can be mid-save, so give it a moment to come back
    if (now - s.gone < 10_000) continue;
    seen.delete(id); if (s.last?.agent && s.state === 'busy') out.push({ ...s.last, closed: true });
  }
  return out;
}

// The end of a conversation as one line for a notification. Empty when there is nothing worth saying.
export function lastWords(items, needs) {
  const x = needs ? items.findLast((i) => i.r === 'ask' || i.r === 't') : items.findLast((i) => i.r === 'a' || i.r === 'note');
  if (!x) return needs ? 'It has a question for you.' : 'Finished.';
  if (x.r === 'note' && x.t === 'Stopped.') return '';
  const t = needs ? x.questions?.[0]?.question || x.title || x.label : x.t;
  return String(t).replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[*`#>|]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 240);
}

// Errors made here carry an HTTP status. Others can have numbers of their own, like a timeout's 23.
export const httpCode = (e) => (Number.isInteger(e.code) && e.code >= 400 && e.code < 600 ? e.code : 0);

// Login throttle, per source address. Five wrong tries lock it; each further lockout waits twice as
// long, up to an hour, so a device grinding away on the home network or tailnet gets nowhere.
const LOCK_TRIES = 5, LOCK_BASE = 5 * 60_000, LOCK_CAP = 60 * 60_000;
/** Milliseconds still to wait, or 0 to let the attempt through. */
export const loginWait = (f, now) => (f && f.until > now ? f.until - now : 0);
/** The new state after a wrong password. */
export function afterFail(f, now) {
  const n = (f?.n ?? 0) + 1;
  if (n < LOCK_TRIES) return { n, strikes: f?.strikes ?? 0, until: f?.until ?? 0 };
  const strikes = (f?.strikes ?? 0) + 1;
  return { n: 0, strikes, until: now + Math.min(LOCK_BASE * 2 ** (strikes - 1), LOCK_CAP) };
}
