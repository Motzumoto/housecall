// Every Claude Code setting, plus CLAUDE.md, plugins, MCP servers and the raw file.
import { $, api, button, confirmBox, el, toast } from './core.js';
import { ai, aiPart, change, loadAi } from './ai.js';

let data = null, home = {}, me = {}, push = null, tail = null, tab = 'app', signOut = () => {}, changeAi = () => {};
export const onChangeAi = (f) => { changeAi = f; };
export const onSignOut = (f) => { signOut = f; };
const words = (k) => { const t = k.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()); return t[0] + t.slice(1).replace(/\b([A-Z])(?=[a-z])/g, (c) => c.toLowerCase()); };

async function save(change, done = 'Saved. Chats use it from their next message.') {
  try { data = await api('/api/settings', 'POST', change); toast(done); draw(true); return true; } catch (e) { toast(e.message, true); return false; }
}
export function toggle(label, value, onchange) {
  const b = button('switch', '', () => onchange(b.getAttribute('aria-checked') !== 'true')); b.append(el('i'));
  b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', Boolean(value)); b.setAttribute('aria-label', label);
  return b;
}
// columns lines the choices up in a grid. An option's third value explains it.
export function choices(label, options, value, onpick, columns) {
  const box = el('div', 'chips'); box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', label);
  if (columns) { box.classList.add('even'); box.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`; }
  for (const [id, name, about] of options) {
    const b = button('chip', name, async () => { if (await onpick(id) === false) return; for (const x of box.children) x.setAttribute('aria-checked', x === b); });
    b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', id === value); if (about) b.append(el('small', '', about)); box.append(b);
  }
  return box;
}

function control(x) {
  const put = (value) => save({ key: x.key, value });
  if (x.type === 'boolean') return { side: toggle(x.key, x.set ? x.value : x.default, put) };
  if (x.options) return { below: choices(x.key, x.options.map((o) => [o, String(o)]), x.set ? x.value : x.default, async (v) => { await put(v); }) };
  const big = !['string', 'integer', 'number'].includes(x.type);
  const f = el(big ? 'textarea' : 'input', `field${big ? ' code-field' : ''}`); f.setAttribute('aria-label', x.key); f.spellcheck = false; f.autocapitalize = 'off';
  if (big) f.rows = 7; else if (x.type !== 'string') f.inputMode = 'decimal';
  f.value = x.set ? (big ? JSON.stringify(x.value, null, 2) : x.value) : ''; if (x.default !== undefined) f.placeholder = `Default: ${x.default}`;
  const go = button('quiet', 'Save', () => {
    let v = f.value;
    if (x.type === 'integer' || x.type === 'number') { v = Number(v); if (!f.value.trim() || Number.isNaN(v)) return toast('Type a number.', true); }
    if (big) { try { v = JSON.parse(v); } catch (e) { return toast(`Not saved. ${e.message}`, true); } }
    put(v);
  });
  if (!big) return { below: el('div', 'inline', f, go) };
  const d = el('details', 'json', el('summary', '', x.set ? 'Show and edit' : 'Set this up'), f, go); // closed, since env can hold keys
  return { below: d };
}
function setting(x) {
  const c = control(x), row = el('div', `setting${x.set ? ' set' : ''}`);
  const head = el('div', 'setting-top', el('div', '', el('b', '', words(x.key)), el('code', '', x.key)), c.side);
  row.append(head);
  if (x.about) {
    const p = el('p', '', x.about); row.append(p);
    if (x.about.length > 160) { p.className = 'short'; const more = button('undo', 'Read more', () => { p.className = ''; more.remove(); }); more.setAttribute('aria-label', `Read more about ${words(x.key)}`); row.append(more); }
  }
  if (c.below) row.append(c.below);
  if (x.set) row.append(button('undo', 'Back to default', async () => { if (await confirmBox(`Remove ${x.key} from your settings? Claude Code goes back to its default.`, 'Remove it')) save({ key: x.key, value: null }, 'Back to default.'); }));
  return row;
}

const own = () => Boolean(ai.local || ai.api); // chats that don't use Claude Code
// MCP servers for those chats. Claude Code keeps its own list.
function ownServers() {
  const top = el('h3', '', ai.claude ? 'For your other models' : 'MCP servers'), put = async (b, done) => { try { await change(b); toast(done); draw(true); } catch (e) { toast(e.message, true); } };
  const rows = ai.servers.map((x) => {
    const row = el('div', 'setting', el('div', 'setting-top', el('div', '', el('b', '', x.name), el('code', '', x.about + (x.tools === null ? '' : `, ${x.tools} tool${x.tools === 1 ? '' : 's'}`))), button('icon', `Remove ${x.name}`, async () => { if (await confirmBox(`Remove the ${x.name} server?`, 'Remove it')) put({ removeServer: x.name }, 'Server removed.'); }, 'bin')));
    if (x.problem) row.append(el('p', 'error', x.problem));
    if (x.allow.length) row.append(el('p', '', `Never asks for: ${x.allow.join(', ')}`), button('undo', 'Ask me again', () => put({ askAgain: x.name }, 'It asks again now.')));
    return row;
  });
  const out = [top, el('p', 'lead', 'Extra tools for your models. They ask you before each use, and you can allow a tool for good. Small models do better with only a few.'), ...(rows.length ? rows : [el('p', 'none', 'No servers yet.')]), el('h3', '', 'Add one')];
  if (!(home.safe || home.canSetUp || home.keySafe)) return [...out, el('p', 'lead', "Server settings can hold keys, and this connection isn't encrypted. Add it on the PC itself, at http://localhost:8470, or over https.")];
  const name = el('input', 'field'), conf = el('textarea', 'field code-field'); name.placeholder = 'Name'; name.setAttribute('aria-label', 'Server name'); name.autocapitalize = 'off'; conf.rows = 7; conf.spellcheck = false; conf.setAttribute('aria-label', 'Server settings'); conf.placeholder = '{ "command": "npx", "args": ["-y", "..."] }';
  const add = button('main', 'Add server', async () => { add.disabled = true; add.textContent = 'Starting it. This can take a minute'; try { await change({ name: name.value, config: conf.value }, '/api/ai/server'); toast('Server added.'); draw(true); } catch (e) { toast(e.message, true); } add.disabled = false; add.textContent = 'Add server'; });
  return [...out, el('p', 'lead', 'Paste the JSON from its instructions. The name is only needed when the JSON has none. Only add servers you trust: they run on this PC as you.'), el('div', 'stack', name, conf, add)];
}

const tabs = {
  app: ['Housecall', () => [...aiPart(() => changeAi()), ...names(), ...notifications(), ...address(), ...tailscale(), el('h3', '', 'This device'), el('p', 'lead', 'To change the password, follow the steps in the README.'), el('div', 'actions', button('quiet', 'Sign out here', () => signOut())), ...others()]],
  settings: ['Claude Code', () => {
    const find = el('input', 'field'), list = el('div'); find.type = 'search'; find.placeholder = `Search ${data.settings.length} settings`; find.setAttribute('aria-label', 'Search settings'); find.id = 'find';
    const go = () => {
      const q = find.value.trim().toLowerCase(), hits = data.settings.filter((x) => `${x.key} ${words(x.key)} ${x.about}`.toLowerCase().includes(q)), mine = hits.filter((x) => x.set), rest = hits.filter((x) => !x.set), all = q || tabs.all;
      list.replaceChildren(...(mine.length ? [el('h3', '', 'Set by you'), ...mine.map(setting)] : []), ...(rest.length ? [el('h3', '', 'Using the default'), ...(all ? rest.map(setting) : [button('quiet', `Show all ${rest.length}`, () => { tabs.all = true; go(); })])] : []), ...(hits.length ? [] : [el('p', 'none', 'No setting matches that.')]));
    };
    find.oninput = go; find.value = tabs.query || ''; find.addEventListener('input', () => { tabs.query = find.value; }); go();
    return [find, list];
  }],
  memory: ['Instructions', () => {
    const f = el('textarea', 'field code-field tall'); f.value = data.memory; f.setAttribute('aria-label', 'CLAUDE.md'); f.spellcheck = false;
    return [el('p', 'lead', 'CLAUDE.md, the instructions every Claude Code session on this PC reads first.'), f, el('div', 'actions', button('main', 'Save instructions', () => save({ memory: f.value }, 'Instructions saved.')))];
  }],
  plugins: ['Plugins', () => {
    const now = data.settings.find((x) => x.key === 'enabledPlugins')?.value || {}, names = Object.keys(now).sort();
    return [el('p', 'lead', 'Turn installed plugins on or off. To add a new one, ask Claude in a chat.'), ...(names.length ? names.map((n) => { const [name, from] = n.split('@'); return el('div', 'setting', el('div', 'setting-top', el('div', '', el('b', '', name), el('code', '', from || '')), toggle(name, now[n], (v) => save({ key: 'enabledPlugins', value: { ...now, [n]: v } })))); }) : [el('p', 'none', 'No plugins are set up.')])];
  }],
  servers: ['MCP servers', () => {
    if (!ai.claude) return ownServers();
    const name = el('input', 'field'), conf = el('textarea', 'field code-field'); name.placeholder = 'Name'; name.setAttribute('aria-label', 'Server name'); name.autocapitalize = 'off'; conf.rows = 5; conf.spellcheck = false; conf.setAttribute('aria-label', 'Server config'); conf.placeholder = '{ "type": "http", "url": "https://..." }';
    const add = button('main', 'Add server', async () => { add.disabled = true; await save({ server: { name: name.value.trim(), config: conf.value } }, 'Server added.'); add.disabled = false; });
    return [...(own() ? [...ownServers(), el('h3', '', 'For Claude Code')] : []), el('p', 'lead', 'Extra tools Claude can use on this PC.'), ...(data.servers.length ? data.servers.map((x) => el('div', 'setting', el('div', 'setting-top', el('div', '', el('b', '', x.name), el('code', '', x.about)), button('icon', `Remove ${x.name}`, async () => { if (await confirmBox(`Remove the ${x.name} server from Claude Code?`, 'Remove it')) save({ server: { name: x.name, remove: true } }, 'Server removed.'); }, 'bin')))) : [el('p', 'none', 'No servers of your own yet.')]), el('h3', '', 'Add one'), el('div', 'stack', name, conf, add)];
  }],
  raw: ['settings.json', () => {
    const f = el('textarea', 'field code-field tall'); f.value = data.raw; f.setAttribute('aria-label', 'settings.json'); f.spellcheck = false;
    return [el('p', 'lead', 'The whole file. It can hold keys and tokens, so mind who can see your screen. A copy is kept before every change.'), f, el('div', 'actions', button('main', 'Save file', () => save({ raw: f.value })))];
  }],
};
function names() {
  if (!ai.claude && !own()) return [];
  const flip = async (on) => { try { await change({ naming: on }); toast(on ? 'Chats name themselves.' : 'Names stay as they are.'); draw(true); } catch (e) { toast(e.message, true); } };
  return [el('h3', '', 'Chat names'), el('div', 'setting', el('div', 'setting-top', el('div', '', el('b', '', 'Chats name themselves')), toggle('Chats name themselves', ai.naming, flip)), el('p', '', 'After a reply, a small model checks whether the name still fits the work. Claude chats use Haiku, the others use their own model, so nothing goes anywhere new. Names you typed stay.'))];
}
function others() {
  const n = me.others; if (!n) return [];
  const go = async () => {
    if (!await confirmBox(`Sign out ${n > 1 ? `the ${n} other sign-ins` : 'the other sign-in'}? They need the password to come back, and an open screen closes.`, 'Sign out')) return;
    try { await api('/api/logout', 'POST', { others: true }); me = await api('/api/me'); toast('Only this device is signed in now.'); draw(true); } catch (e) { toast(e.message, true); }
  };
  return [el('h3', '', 'Other devices'), el('p', 'lead', `${n > 1 ? `${n} other sign-ins are` : 'One other sign-in is'} still active. Each lasts 30 days. If you lost a phone, end them here, then change the password.`), el('div', 'actions', button('danger', n > 1 ? 'Sign out the others' : 'Sign it out', go))];
}
const bytes = (k) => Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
function notifications() {
  const top = el('h3', '', 'Notifications'), say = (t) => [top, el('p', 'lead', t)];
  if (!isSecureContext) return say(home.name ? `iPhones only allow these from the secure address. Open https://${home.name}, sign in, and add that one to your Home Screen.` : 'These need a secure address. You can set one up below.');
  if (!window.PushManager || !navigator.serviceWorker) return say('On iPhone, add Housecall to your Home Screen and open it from there. Then you can turn these on here.');
  if (!push) return say("Couldn't check notifications. Close Settings and open it again.");
  const want = push.phones.find((p) => p.endpoint === push.mine?.endpoint)?.want || 'off';
  return [top, el('p', 'lead', 'Hear from your agents and chats while Housecall is closed.'), choices('Notifications', [['off', 'Off'], ['needs', 'When I am needed'], ['all', 'Finished too']], want, async (v) => {
    try {
      if (v !== 'off' && await Notification.requestPermission() !== 'granted') throw new Error('Your phone is blocking these. Allow notifications for Housecall in its settings.'); // must come first: it only works straight from a tap
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription() || (v !== 'off' && await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(push.key) }));
      if (sub) push = { ...await api('/api/push', 'POST', { sub: sub.toJSON(), want: v }), mine: sub };
      if (v === 'off') { await sub?.unsubscribe?.(); push.mine = null; }
      toast(v === 'off' ? 'Notifications are off.' : 'Notifications are on.');
    } catch (e) { toast(e.message, true); return false; }
  })];
}
function newAddress(top) {
  const why = el('p', 'lead', 'Gives this PC an https address, which phones need for notifications. You need a domain at Cloudflare and a Cloudflare key that can edit its DNS.');
  if (!home.canSetUp) return [top, why, el('p', 'lead', 'Set it up on the PC itself, at http://localhost:8470.')];
  const name = el('input', 'field'), key = el('input', 'field'); name.placeholder = 'home.example.com'; name.autocapitalize = 'off'; name.spellcheck = false; name.setAttribute('aria-label', 'Address'); key.type = 'password'; key.autocomplete = 'off'; key.placeholder = 'Cloudflare key'; key.setAttribute('aria-label', 'Cloudflare key');
  const go = button('main', 'Set it up', async () => {
    go.disabled = true; go.textContent = 'Getting a certificate';
    try { home = await api('/api/home/setup', 'POST', { name: name.value, key: key.value }); toast(`Done. Open https://${home.name} on your phone.`); draw(true); } catch (e) { toast(e.message, true); }
    go.disabled = false; go.textContent = 'Set it up';
  });
  return [top, why, el('div', 'stack', name, key, go), el('p', 'lead', 'This can take a few minutes. The address points at this PC on your home network, so it only opens at home or over your VPN.')];
}
function address() {
  const top = el('h3', '', 'Secure address'); if (!home.name) return newAddress(top);
  const end = new Date(home.until).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
  const out = [top, el('p', 'lead', `https://${home.name} only opens on your home network or VPN. ${home.key ? `Its certificate renews itself. This one lasts until ${end}.` : `Its certificate lasts until ${end}. Add a Cloudflare key so it can renew itself.`}`)];
  if (home.problem) out.push(el('p', 'error', `The last renewal failed. ${home.problem}`));
  if ((!home.key || home.problem) && !(home.safe || home.canSetUp)) out.push(el('p', 'lead', 'To add a key, open the https address above.'));
  else if (!home.key || home.problem) {
    const f = el('input', 'field'); f.type = 'password'; f.autocomplete = 'off'; f.placeholder = 'Cloudflare key'; f.setAttribute('aria-label', 'Cloudflare key');
    const go = button('quiet', 'Save key', async () => { go.disabled = true; try { home = await api('/api/home/key', 'POST', { key: f.value }); toast('Key saved. It works.'); draw(true); } catch (e) { toast(e.message, true); } go.disabled = false; });
    out.push(el('div', 'inline', f, go));
  }
  return out;
}
function tailscale() {
  const top = el('h3', '', 'Tailscale'); if (!tail) return [];
  const about = el('p', 'lead', 'Lets your Tailscale devices open Housecall away from home. Anyone on your tailnet can then reach the sign-in page.');
  const flip = async (on) => {
    const away = /^100\.|\.ts\.net$/.test(location.hostname);
    if (!on && !await confirmBox(away ? "You're connected over Tailscale. Turning it off cuts you off here until you're home." : 'Turn off Tailscale access? Devices using it are cut off.', 'Turn it off')) return;
    try { tail = await api('/api/tailscale', 'POST', { on }); toast(on ? 'Tailscale is on.' : 'Tailscale is off.'); draw(true); } catch (e) { toast(e.message, true); }
  };
  const row = el('div', 'setting', el('div', 'setting-top', el('div', '', el('b', '', 'Allow Tailscale'), tail.address ? el('code', '', tail.address) : null), toggle('Allow Tailscale', tail.on, flip)));
  if (!tail.address) row.append(el('p', '', "Tailscale isn't connected on this PC right now."));
  return [top, about, row];
}
function draw(keep) {
  if (!ai.claude && !(tab === 'servers' && own())) tab = 'app'; // the rest is about Claude Code
  const top = $('config-in').scrollTop;
  $('tabs').replaceChildren(...Object.entries(tabs).filter(([id, t]) => Array.isArray(t) && (ai.claude || id === 'app' || (id === 'servers' && own()))).map(([id, [name]]) => { const b = button('tab', name, () => { tab = id; draw(); }); b.setAttribute('aria-current', id === tab ? 'page' : 'false'); return b; }));
  $('config-body').replaceChildren(...tabs[tab][1]());
  $('config-in').scrollTop = keep ? top : 0;
  $('tabs').querySelector('[aria-current=page]').scrollIntoView({ inline: 'center', block: 'nearest' });
}
export async function showConfig() {
  $('config-body').replaceChildren(el('p', 'none', 'Reading your settings'));
  try {
    data = await api('/api/settings'); await loadAi();
    [home, me, tail, push] = await Promise.all([api('/api/home').catch(() => ({})), api('/api/me').catch(() => ({})), api('/api/tailscale').catch(() => null), api('/api/push').then(async (p) => ({ ...p, mine: await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription() })).catch(() => null)]);
    draw();
  } catch (e) { $('config-body').replaceChildren(el('p', 'error', e.message), button('quiet', 'Try again', showConfig)); }
}
