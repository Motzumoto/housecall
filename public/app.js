import { md } from './md.js';
import { $, api, button, confirmBox, copy, el, fileUrl, icon, isPicture, s, sendFile, sheet, size, still, swipe, toast, touch, whenSignedOut } from './core.js';
import { browse, openFile } from './files.js';
import { showScreen, hideScreen } from './screen.js';
import { choices, onChangeAi, onSignOut, showConfig } from './config.js';
import { makeCat } from './cat.js';
import { again, forget, open as openPicture, picturesIn, sayWithPictures } from './viewer.js';
import { holds } from './hold.js';
import { ai, anyAi, kindOf, loadAi, modelList, modelName, setUpAi } from './ai.js';

const EFFORTS = [['default', 'Default'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max']];
const MODES = [['auto', 'Auto', 'Claude gets on with it. An automatic check stops risky steps.'], ['default', 'Ask me first', 'You approve each step that needs permission, right here in the chat.'], ['acceptEdits', 'Edit files freely', 'File changes go through. Other steps still ask you.'], ['plan', 'Plan only', 'Claude looks around and writes a plan. Nothing changes until you approve it.'], ['bypassPermissions', 'Never ask', 'Nothing is checked or asked. Claude can delete or run anything on the PC.']];
const OWN_MODES = [['default', 'Ask me first', 'It reads files in its folder. You approve every change, every command and anything outside that folder.'], ['acceptEdits', 'Edit files freely', 'Changes inside its folder go through. Commands still ask you.'], ['bypassPermissions', 'Never ask', 'Nothing is checked or asked. The model can delete or run anything on the PC.']];
const fresh = () => ({ model: ai.model, effort: 'default', mode: 'auto', cwd: '' });
let chats = [], agents = [], chat = null, opts = fresh(), source = null, stick = true, nodes = [], place = 'room', commands = [], home = '';

// ---------- the house: one window per recent chat, lit while Claude works, blue when it needs you ----------
function house(into) {
  const v = s('svg', { viewBox: '0 0 240 138', class: 'house', 'aria-hidden': 'true' });
  s('path', { class: 'trim', d: 'M176 8h16v30h-16z' }, v);
  s('path', { class: 'roof', d: 'M120 2 236 46H4z' }, v);
  s('path', { class: 'front', d: 'M18 46h204v88H18z' }, v);
  s('path', { class: 'trim', d: 'M18 46h204v3H18zM18 88h204v2H18z' }, v);
  const wins = [];
  for (let i = 0; i < 9; i++) {
    const up = i < 5, x = up ? 34 + i * 38 : [34, 72, 148, 186][i - 5], y = up ? 55 : 97;
    const g = s('g', { class: 'win empty' }, v);
    s('ellipse', { class: 'halo', cx: x + 10, cy: y + 13, rx: 21, ry: 23 }, g);
    s('rect', { class: 'pane', x, y, width: 20, height: 26 }, g);
    s('path', { class: 'bar', d: `M${x + 10} ${y}v26M${x} ${y + 12}h20` }, g);
    s('rect', { class: 'frame', x: x - 3, y: y - 3, width: 26, height: 32 }, g);
    wins.push(g);
  }
  s('path', { class: 'trim', d: 'M110 100h20v34h-20z' }, v);
  s('path', { class: 'ground', d: 'M0 133h240v3H0z' }, v);
  into.replaceChildren(v);
  return () => wins.forEach((g, i) => {
    const c = [...agents, ...chats][i];
    g.setAttribute('class', `win${c ? '' : ' empty'}${c?.asking ? ' ask' : c && lit(c) ? ' on' : ''}${c && c.id === (chat?.lead || chat?.id) ? ' here' : ''}`);
    g.onclick = c ? () => go(c.id) : null;
  });
}
const paintSide = house($('house'));
let paintHello = null;
house($('gate-house'));

// ---------- chat list ----------
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};
const plural = (n, t) => `${n} ${t}${n === 1 ? '' : 's'}`, atWork = (on, all) => (on === all ? `${plural(all, 'helper')} working` : `${on} of ${all} helpers working`);
const helping = (c) => c.helpers?.[0] || 0, lit = (c) => c.busy || helping(c) > 0;
const stateOf = (c) => (c.asking ? 'Needs your answer' : helping(c) ? atWork(...c.helpers) : c.busy ? c.line || 'Working now' : c.status === 'shell' ? 'Waiting on background work' : c.agent ? `Idle, ${ago(c.updated).toLowerCase()}` : c.line ? `${ago(c.updated)} · ${c.line}` : ago(c.updated));
const askingFirst = (list) => [...list].sort((a, b) => Boolean(b.asking) - Boolean(a.asking));
function chatRow(c, here, hit) {
  const row = el('div', `row${c.asking ? ' ask' : lit(c) ? ' on' : ''}${c.id === here ? ' here' : ''}`), open = button('open', '', () => go(c.id, false, hit?.at));
  if (c.id === here) open.setAttribute('aria-current', 'true');
  open.append(el('i', 'lamp'), el('span', '', el('b', '', c.title), el('small', '', hit?.said || stateOf(c))));
  row.append(open); return row;
}
// ---------- searching what was said ----------
let hits = null, findTimer = 0; // hits: chat id -> { at, said }, or null when nothing is typed
$('find-chat').oninput = () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(async () => {
    const want = $('find-chat').value.trim();
    try { const r = want && await api(`/api/search?q=${encodeURIComponent(want)}`); if (want !== $('find-chat').value.trim()) return; hits = r ? new Map(r.hits.map((h) => [h.id, h])) : null; drawList(); } catch (e) { toast(e.message, true); }
  }, 200);
};
let listHeld = false; // a list update must not pull a row out from under a finger
function drawList() {
  const here = place === 'room' && (chat?.lead || chat?.id), calls = [...agents, ...chats].filter((c) => c.asking && c.id !== here).length;
  for (const b of document.querySelectorAll('.menu.icon')) { b.classList.toggle('calls', calls > 0); b.setAttribute('aria-label', calls ? `Show chats, ${calls} need${calls > 1 ? '' : 's'} your answer` : 'Show chats'); }
  if (listHeld) return;
  const top = $('list').scrollTop, shown = hits ? chats.filter((c) => hits.has(c.id)) : askingFirst(chats);
  $('find-chat').hidden = chats.length < 5 && !hits;
  $('list').replaceChildren(...(agents.length && !hits ? [el('h2', 'group', 'Running on the PC'), ...askingFirst(agents).map((a) => chatRow(a, here)), el('h2', 'group', 'Your chats')] : []), ...(shown.length ? shown.map((c) => {
    const row = chatRow(c, here, hits?.get(c.id)); row.classList.add('mine');
    row.append(button('icon', `Delete ${c.title}`, () => askDelete(c), 'bin')); // a mouse gets this, a finger swipes
    swipe(row, { start: (d) => { listHeld = d < 0; return d < 0; }, move: (d) => { row.style.transform = `translateX(${Math.max(-120, Math.min(0, d))}px)`; }, end: (d) => { listHeld = false; row.style.transform = ''; if (d < -80) askDelete(c); } });
    return row;
  }) : [el('p', 'none', hits ? 'No chat mentions that.' : 'No chats yet. Each one gets its own window.')]));
  $('list').scrollTop = top;
  paintSide(); paintHello?.();
}
async function askDelete(c) {
  const files = c.id === chat?.id && chat.items.some((x) => x.files);
  if (!await confirmBox(`Delete "${c.title}"${files ? ' and the files you attached to it' : ''}?${lit(c) ? ' It is still working and will be stopped.' : ''} This can't be undone.`, 'Delete chat')) return false;
  try { await api(`/api/chats/${c.id}`, 'DELETE'); if (chat?.id === c.id) go(null, true); return true; } catch (e) { toast(e.message, true); }
}
function drawUsage(u) {
  const names = { five_hour: ['5 hours', { hour: 'numeric', minute: '2-digit' }], seven_day: ['this week', { weekday: 'short', hour: 'numeric' }] };
  const bits = Object.entries(u || {}).filter(([k, v]) => names[k] && Number.isFinite(v.used) && !(v.resets * 1000 < Date.now())).map(([k, v]) => `${Math.round(v.used * 100)}% ${names[k][0]}${v.resets ? `, resets ${new Date(v.resets * 1000).toLocaleString(undefined, names[k][1])}` : ''}`);
  $('usage').textContent = `Claude usage: ${bits.join('\n')}`; $('usage').hidden = !bits.length;
}

// ---------- conversation ----------
// A file change keeps its - and +, and gets their colors.
const detail = (it) => (it.diff ? el('code', 'diff', ...it.detail.split('\n').map((l, i) => el('span', (i && { '-': 'gone', '+': 'came' }[l[0]]) || '', l))) : el('code', '', it.detail));
function fillStep(d, it) {
  const state = it.ok === null ? (chat.asking ? 'wait-you' : chat.busy ? 'run' : 'cut') : it.ok ? 'done' : 'bad';
  d.className = state;
  const sum = el('summary', '', el('span', '', it.label)), word = { run: 'Working', 'wait-you': 'Needs you', cut: 'Not finished', bad: "Didn't work", done: '' }[state];
  if (word) sum.append(el('em', '', word));
  d.replaceChildren(sum, el('pre', '', detail(it), it.out ? el('code', '', `${it.diff ? '' : '\n'}\n${it.out}`) : null), ...Array.from({ length: it.pics || 0 }, (_, i) => {
    const picture = () => { const p = el('img', 'peek'); p.alt = it.pics > 1 ? `Picture ${i + 1} of ${it.pics}, ${it.label}` : it.label; p.loading = 'lazy'; p.src = `/api/picture?chat=${encodeURIComponent(chat.id)}&step=${encodeURIComponent(it.id)}&n=${i}`; p.onerror = () => p.replaceWith(el('p', 'none', 'This picture is no longer kept.')); return p; };
    const b = button('seen', '', () => openPicture(b, '.seen', d)), p = picture(); b.pic = { url: p.getAttribute('src'), name: `${it.label.replace(/[^\w .-]+/g, ' ').trim().slice(0, 60) || 'picture'}${i ? ` ${i + 1}` : ''}` }; b.append(p); return b;
  }));
}
async function reply(it, data, card) {
  for (const b of card.querySelectorAll('button')) b.disabled = true;
  try { await api(`/api/chats/${chat.id}/answer`, 'POST', { id: it.id, ...data }); } catch (e) { toast(e.message, true); for (const b of card.querySelectorAll('button')) b.disabled = false; }
}
function request(it) {
  if (it.state !== 'open') {
    const said = it.answers ? Object.entries(it.answers).map(([q, a]) => `${q} ${a || 'No answer'}`).join('\n') : `${{ yes: it.kind === 'plan' ? 'You approved the plan' : 'You allowed', no: it.kind === 'plan' ? 'You sent the plan back' : 'You said no to', gone: 'No longer needed' }[it.state]}: ${it.title}`;
    return el('p', 'answered', said);
  }
  const card = el('div', 'request');
  if (it.kind === 'questions') {
    const got = {};
    for (const q of it.questions) {
      const set = el('fieldset', '', el('legend', '', q.question)), picked = new Set(), other = el('input', 'field');
      const note = () => { got[q.question] = [...picked, other.value.trim()].filter(Boolean).join(', '); send.disabled = it.questions.some((x) => !got[x.question]); };
      for (const o of q.options || []) {
        const b = button('pick', o.label, () => {
          if (picked.has(o.label)) picked.delete(o.label); else { if (!q.multiSelect) { picked.clear(); other.value = ''; } picked.add(o.label); }
          for (const x of set.querySelectorAll('.pick')) x.setAttribute('aria-checked', picked.has(x.dataset.label)); note();
        });
        if (o.description) b.append(el('small', '', o.description));
        b.dataset.label = o.label; b.setAttribute('role', q.multiSelect ? 'checkbox' : 'radio'); b.setAttribute('aria-checked', 'false'); set.append(b);
      }
      other.placeholder = 'Something else'; other.setAttribute('aria-label', `Something else: ${q.question}`);
      other.oninput = () => { if (!q.multiSelect && other.value) { picked.clear(); for (const x of set.querySelectorAll('.pick')) x.setAttribute('aria-checked', 'false'); } note(); };
      set.append(other); card.append(set);
    }
    const send = button('main', 'Send answer', () => reply(it, { allow: true, answers: got }, card)); send.disabled = true;
    card.append(el('div', 'actions', send, button('quiet', 'Skip', () => reply(it, { allow: false, note: 'They skipped the question.' }, card))));
    return card;
  }
  card.append(el('h3', '', it.kind === 'plan' ? 'Claude has a plan' : `Allow this? ${it.title}`));
  if (it.kind === 'plan') { const p = el('div', 'plan it'); p.innerHTML = md(it.detail); card.append(p); } else card.append(el('p', '', `Uses ${it.tool.replace(/^mcp__/, '').replace(/_+/g, ' ')} on the PC${it.by ? `, for the helper ${chat.team?.find((h) => h.id === it.by)?.name || ''}` : ''}`), el('pre', '', detail(it)));
  const why = el('input', 'field'); why.placeholder = it.kind === 'plan' ? 'What to change, if anything' : 'If not, what to do instead'; why.setAttribute('aria-label', why.placeholder);
  const acts = el('div', 'actions', button('main', it.kind === 'plan' ? 'Go ahead' : 'Allow', () => reply(it, { allow: true }, card)), button('danger', it.kind === 'plan' ? 'Keep planning' : "Don't allow", () => reply(it, { allow: false, note: why.value }, card)));
  if (it.always?.length) acts.append(button('quiet', 'Always allow', async () => { if (await confirmBox(`Always allow this from now on? ${kindOf(chat.model) === 'claude' ? "It's saved in Claude Code's rules" : 'You can undo it under MCP servers in Settings'}:\n${it.always.join('\n')}`, 'Always allow', 'main')) reply(it, { allow: true, always: true }, card); }));
  card.append(why, acts);
  return card;
}
// A finished run of steps folds into one line, and a run in progress shows its last three.
// Never while someone is reading further up, since that would move the page under them.
function foldSteps(box) {
  if (!box || !stick) return;
  const loose = () => [...box.children].filter((n) => !n.classList.contains('fold')), after = box.nextElementSibling;
  const over = !chat.busy || Boolean(after && !after.matches('.wait, .ask-agent')), total = box.querySelectorAll('details:not(.fold)').length;
  let fold = box.querySelector('.fold');
  for (const n of loose().slice(0, over && total > 2 ? undefined : -3)) {
    if (n.open || n.matches('.run, .wait-you')) break;
    if (!fold) { fold = el('details', 'fold', el('summary')); box.prepend(fold); }
    fold.append(n);
  }
  if (!fold) return;
  const count = fold.childElementCount - 1, bad = fold.querySelectorAll('.bad').length;
  fold.firstChild.replaceChildren(el('span', '', `${count}${loose().length ? ' earlier' : ''} step${count > 1 ? 's' : ''}`), ...(bad ? [el('em', '', `${bad} didn't work`)] : []));
}
const foldAll = () => $('log').querySelectorAll('.steps').forEach(foldSteps);
function draw(i) {
  const it = chat.items[i];
  if (nodes[i]) {
    if (it.r === 'a') { nodes[i].innerHTML = md(it.t); picturesIn(nodes[i]); } // md() escapes everything it is given
    if (it.r === 't') { fillStep(nodes[i], it); foldSteps(nodes[i].closest('.steps')); }
    if (it.r === 'ask') { const n = request(it); nodes[i].replaceWith(n); nodes[i] = n; }
    return;
  }
  let n;
  if (it.r === 'u') {
    if (it.files) {
      $('log').append(el('div', 'sent-files', ...it.files.map((f) => {
        const b = button(isPicture(f.name) ? 'photo' : 'doc', '', () => (b.pic ? openPicture(b, '.photo', b.parentElement) : openFile(f.path)));
        if (isPicture(f.name)) { const p = el('img'); b.pic = { url: fileUrl(f.path, true), name: f.name }; p.src = b.pic.url; p.alt = f.name; p.loading = 'lazy'; p.onload = () => { if (stick) $('scroll').scrollTop = $('scroll').scrollHeight; }; b.append(p); } else b.append(icon('file'), el('span', '', f.name), el('small', '', size(f.size)));
        return b;
      })));
    }
    if (!it.t.trim()) { nodes[i] = $('log').lastElementChild; return; }
    n = el('div', 'me', it.to ? el('b', '', `To ${it.to}`) : null);
    sayWithPictures(n, it.t);
  }
  if (it.r === 'note') n = el('p', 'note', it.t);
  if (it.r === 'peer') n = el('div', 'peer', el('b', '', `From ${it.from}`), el('p', '', it.t));
  if (it.r === 'ask') n = request(it);
  if (it.r === 'a') { n = el('div', 'it'); n.innerHTML = md(it.t); picturesIn(n); }
  if (it.r === 't') {
    n = el('details'); fillStep(n, it);
    let box = $('log').lastElementChild;
    if (!box?.classList.contains('steps')) { box = el('div', 'steps'); $('log').append(box); }
    box.append(n); nodes[i] = n;
    return;
  }
  if (n.matches('.me, .it, .peer')) n.tabIndex = 0; // for holding it with the keyboard
  nodes[i] = n; $('log').append(n);
}
function drawAll() {
  nodes = []; $('log').replaceChildren(); paintHello = null;
  if (!chat?.items.length) {
    const pic = el('div', 'pic'), recent = el('nav', 'recent'); recent.setAttribute('aria-label', 'Recent chats');
    $('log').append(el('div', 'hello', pic, el('h2', '', "You're home, sort of."), el('p', '', `${kindOf(opts.model) === 'claude' ? 'Claude is on your PC with your files, projects and tools' : `${modelName(opts.model)} can work with the files on your PC`}. Anything you start keeps going if you close this.`), recent));
    const windows = house(pic);
    paintHello = () => { windows(); recent.replaceChildren(...[...agents, ...chats].sort((a, b) => Boolean(b.asking) - Boolean(a.asking) || Boolean(lit(b)) - Boolean(lit(a)) || b.updated - a.updated).slice(0, 3).map((c) => chatRow(c))); };
    paintHello();
  } else { chat.items.forEach((_, i) => draw(i)); foldAll(); }
  settle();
}
let wasBusy = false;
function settle() {
  const busy = Boolean(chat?.busy), last = chat?.items.at(-1);
  if (wasBusy && !busy) again();
  wasBusy = busy;
  $('log').querySelector('.live')?.classList.remove('live');
  clearTail(); $('log').querySelector('.carry-on')?.remove();
  if (last?.cut && !busy && !chat.helper) $('log').append(el('div', 'carry-on', button('main', 'Carry on', async (e) => { e.target.disabled = true; try { await api('/api/send', 'POST', { chat: chat.id, text: 'You were cut off. Check what was finished, then carry on where you left off.' }); } catch (x) { toast(x.message, true); e.target.disabled = false; } })));
  if (chat?.agent && chat.asking) $('log').append(el('div', 'request ask-agent', el('h3', '', 'This session needs your answer'), el('p', '', 'It is showing a question or a permission prompt in its terminal.'), el('div', 'actions', button('main', 'Open the terminal', terminalSheet))));
  else if (chat?.helper && chat.asking) $('log').append(el('div', 'request ask-agent', el('h3', '', 'This helper needs your answer'), el('p', '', 'Its question is in the chat of the lead.'), el('div', 'actions', button('main', 'Go and answer', () => go(chat.lead)))));
  else if (busy && last?.r === 'a' && last.t) nodes.at(-1)?.classList.add('live');
  else if (busy && !(last?.r === 'ask' && last.state === 'open')) $('log').append(el('p', 'wait', el('i'), last?.r === 't' ? 'Working on it' : 'Thinking'));
  $('title').textContent = chat?.title || 'New chat';
  $('text').placeholder = chat?.agent ? 'Message this session' : chat?.helper ? 'Message this helper' : chat?.team?.length || chat?.swarm ? 'Message the lead' : 'Ask for something on the PC';
  document.title = chat?.title ? `${chat.title} · Housecall` : 'Housecall';
  if (chat && !chat.agent) for (const k of ['model', 'effort', 'mode', 'cwd']) if (chat[k]) opts[k] = chat[k];
  drawOptions(); goButton(); drawTeam();
  foldSteps([...$('log').querySelectorAll('.steps')].at(-1));
  if (stick) $('scroll').scrollTop = $('scroll').scrollHeight;
  $('down').hidden = stick || !chat?.items.length;
  moth.wake();
}

// ---------- a swarm: the lead's chat, with one small window for each helper ----------
let board = null; // redraws the open sheet
const lampOf = (h) => (h.asking ? 'ask' : { busy: 'on', failed: 'bad' }[h.state] || '');
const spent = (n) => (n < 1000 ? `${n}` : n < 1e6 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`), lasted = (h) => { const m = Math.max(0, (h.ended || Date.now()) - h.began) / 60_000; return m < 1 ? 'under a minute' : m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`; };
const doing = (h) => (h.asking ? 'Needs your answer' : { busy: h.now || 'Working', done: 'Finished', failed: "Didn't finish", stopped: 'Stopped' }[h.state]);
function drawTeam() {
  const t = chat?.team || [], on = t.filter((h) => h.state === 'busy').length, ask = t.find((h) => h.asking);
  const planning = !t.length && chat?.swarm && chat.busy;
  $('team').hidden = !t.length && !planning; $('to-lead').hidden = !chat?.helper; if ($('team').hidden) return board?.();
  $('team-lamps').replaceChildren(...t.slice(-14).map((h) => el('i', `${lampOf(h)}${chat.id.endsWith(`:${h.id}`) ? ' here' : ''}`)));
  $('team-text').textContent = planning ? 'The lead is planning' : ask ? `${ask.name} needs you` : on ? (chat.helper ? `${on} of ${t.length} working` : atWork(on, t.length)) : chat.helper ? 'None working' : `${plural(t.length, 'helper')}, none working`;
  $('team').className = ask ? 'ask' : on || planning ? 'on' : ''; board?.();
}
$('to-lead').onclick = () => go(chat.lead);
const stopHelper = async (lead, h) => { if (await confirmBox(`Stop ${h.name}? What it already changed stays.`, 'Stop it')) try { await api(`/api/chats/${lead}/helpers`, 'POST', { id: h.id, stop: true }); } catch (e) { toast(e.message, true); } };
$('board').onclick = () => {
  const lead = chat.lead || chat.id, list = el('div', 'team'), about = el('p', 'lead'), all = button('danger', 'Stop everything', async () => {
    if (!await confirmBox('Stop the lead and all its helpers? What they already changed stays, and a message gets the lead going again.', 'Stop everything')) return;
    try { await api(`/api/chats/${lead}/stop`, 'POST', { all: true }); } catch (e) { toast(e.message, true); }
  });
  const rows = new Map(), box = sheet('Swarm', about, list, el('div', 'actions', all));
  // rows are kept and only their words change, so one never moves away under a finger
  const row = (id, name, open, stop) => {
    if (!rows.has(id)) { const say = el('small'), b = button('open', '', () => { box.close(); open(); }), r = el('div', 'row', b, stop ? button('icon', `Stop ${name}`, stop, 'stop') : null); b.append(el('i', 'lamp'), el('span', '', el('b', '', name), say)); list.append(r); rows.set(id, { r, say }); }
    return rows.get(id);
  };
  const draw = () => {
    const t = chat?.team || [], on = t.filter((h) => h.state === 'busy').length, boss = chats.find((c) => c.id === lead);
    about.textContent = !t.length ? 'No helpers yet. The lead reads up first, then starts them.' : `${on ? atWork(on, t.length) : 'No helper is working'}. ${spent(t.reduce((n, h) => n + h.tokens, 0))} tokens in the helpers so far.`;
    const top = row('lead', 'The lead', () => go(lead)); top.r.className = `row${boss?.busy ? ' on' : ''}`; top.say.textContent = boss?.busy ? 'Working now' : on ? 'Waiting for the helpers' : 'Ready for a message';
    for (const h of t) { const x = row(h.id, h.name, () => go(`h:${lead}:${h.id}`), () => stopHelper(lead, h)); x.r.className = `row ${lampOf(h)}`; x.r.classList.toggle('over', h.state !== 'busy'); const s = `${h.model ? `${modelName(h.model)} · ` : ''}${doing(h)} · ${lasted(h)} · ${spent(h.tokens)} tokens`; if (x.say.textContent !== s) x.say.textContent = s; }
    all.hidden = !on && !boss?.busy;
  };
  const tick = setInterval(draw, 10_000); box.d.addEventListener('close', () => { board = null; clearInterval(tick); });
  board = draw; draw();
};
$('new-swarm').onclick = () => {
  menu(false);
  const o = { ...fresh(), model: kindOf(ai.model) === 'claude' ? ai.model : 'default', size: 'auto', helper: 'match' }, part = (t, about, ...kids) => el('section', '', el('h3', '', t), about ? el('p', '', about) : null, ...kids);
  const job = el('textarea', 'field'), err = el('p', 'error'), where = el('p', 'path', home || 'Your home folder'); job.rows = 5; job.placeholder = 'What should they get done?'; job.setAttribute('aria-label', 'The job'); err.setAttribute('role', 'alert');
  try { job.value = localStorage.getItem('draft:swarm') || ''; } catch { /* private mode */ } job.oninput = () => store('draft:swarm', job.value);
  const go1 = button('main', 'Start the swarm', async () => {
    if (!job.value.trim()) { err.textContent = 'Write down the job first.'; return job.focus(); }
    go1.disabled = true; err.textContent = '';
    try { const { id } = await api('/api/send', 'POST', { text: job.value, model: o.model, effort: o.effort, mode: o.mode, cwd: o.cwd, swarm: { size: o.size, model: o.helper } }); store('draft:swarm', ''); box.close(); go(id); } catch (e) { err.textContent = e.message; }
    go1.disabled = false;
  });
  const pickModel = (k) => { const f = modelList(o[k], async (v) => { o[k] = v; }, 'claude'); f.setAttribute('aria-label', k === 'model' ? 'Model of the lead' : 'Model of the helpers'); if (k === 'helper') { f.querySelector('option').textContent = 'Same as the lead'; const m = el('option', '', 'Matched to each part'); m.value = 'match'; f.prepend(m); f.value = o[k]; } return f; };
  const box = sheet('New swarm', part('The job', 'A lead splits it into parts, starts a helper for each and checks their work.', job), part('Helpers at once', 'On Auto, the lead sizes the team to the job, up to 8. Each helper uses your Claude usage like a chat of its own.', choices('Helpers at once', ['auto', 2, 3, 4, 6, 8].map((n) => [n, n === 'auto' ? 'Auto' : String(n)]), o.size, (v) => { o.size = v; }, 3)),
    part('Lead', '', pickModel('model')), part('Helpers', 'Matched: easy parts go to Haiku, everyday ones to Sonnet, hard ones to Opus.', pickModel('helper')), part('Folder they work in', '', where, button('quiet', 'Choose a folder', () => browse({ start: o.cwd || home, pick: (p) => { o.cwd = p; where.textContent = p; } }))),
    part('Permission', '', choices('Permission', MODES.filter((m) => m[0] !== 'plan'), o.mode, async (v) => { if (v === 'bypassPermissions' && !await confirmBox('Let the lead and every helper do anything on the PC without asking or being checked?', 'Never ask')) return false; o.mode = v; }, 1)), err, el('div', 'actions', go1));
  if (!touch.matches) job.focus();
};
let skip = 0; // steps of a long session that were left out
let queued = false;
function soon(i) {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; if (chat?.items[i]) { draw(i); settle(); } });
}
$('scroll').addEventListener('scroll', () => {
  const b = $('scroll'), was = stick; stick = b.scrollHeight - b.scrollTop - b.clientHeight < 60;
  if (stick && !was && chat) foldAll(); // what finished while they were reading further up
  $('down').hidden = stick || !chat?.items.length; moth.wake();
}, { passive: true });
$('down').onclick = () => { stick = true; $('scroll').scrollTo({ top: $('scroll').scrollHeight, behavior: still.matches ? 'auto' : 'smooth' }); };
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.path-link')) openFile(e.target.textContent, usePath); });
document.addEventListener('click', async (e) => { // also in files opened from the PC
  if (e.target.matches('.path-link')) return openFile(e.target.textContent, usePath);
  if (!e.target.matches('.copy')) return;
  const b = e.target, ok = await copy(b.closest('.code').querySelector('code').textContent);
  b.textContent = ok ? 'Copied' : "Couldn't copy"; setTimeout(() => { b.textContent = 'Copy'; }, 1800);
});

// ---------- live connection ----------
// The phone drops the connection whenever the page is out of sight. Back again, only what changed is redrawn, so your place and a half-filled answer stay.
const same = (a, b) => b && a.r === b.r && a.id === b.id && String(b.t || '').startsWith(a.t || '');
const clearTail = () => { $('log').querySelector('.wait')?.remove(); $('log').querySelector('.request.ask-agent')?.remove(); };
let jump = -1; // the message a search led to
function catchUp(next, left) {
  const had = chat?.id === next.id && nodes.length && left === skip ? chat.items : null, at = $('scroll').scrollTop;
  chat = next; skip = left;
  if (had?.every((x, i) => same(x, next.items[i]))) { clearTail(); next.items.forEach((x, i) => { if (JSON.stringify(x) !== JSON.stringify(had[i])) draw(i); }); settle(); } else { drawAll(); if (!stick) $('scroll').scrollTop = at; }
  if (nodes[jump]) { stick = false; nodes[jump].scrollIntoView({ block: 'center' }); nodes[jump].classList.add('found'); }
  jump = -1; drawList();
}
function connect() {
  source?.close();
  source = new EventSource(`/api/events${chat?.id ? `?chat=${encodeURIComponent(chat.id)}` : ''}`);
  const mine = source;
  source.onopen = () => { $('offline').hidden = true; };
  source.onerror = () => {
    if (mine !== source) return;
    $('offline').hidden = false;
    // a refused stream does not retry by itself, so check whether we were signed out
    if (mine.readyState === 2) setTimeout(() => { if (mine === source) api('/api/me').then((m) => (m.signedIn ? connect() : gate()), () => connect()); }, 3000);
  };
  source.onmessage = (e) => {
    if (mine !== source) return;
    const m = JSON.parse(e.data);
    if (m.k === 'list') {
      chats = m.chats; agents = m.agents || []; drawUsage(m.usage);
      if (m.badge !== undefined) navigator.setAppBadge?.(m.badge).catch(() => {}); // the number on the app icon
      const c = lookup(chat?.id);
      if (chat?.id && !c) { if (chat.agent) toast(`${chat.title || 'That session'} has closed.`); return go(null, true); }
      if (c && chat.items) { const was = `${chat.busy}${chat.asking}`; Object.assign(chat, c); if (was !== `${c.busy}${c.asking}`) chat.items.forEach((it, i) => { if (it.r === 't' && it.ok === null) draw(i); }); settle(); }
      drawList();
    }
    if (m.k === 'chat') catchUp(m.chat, m.skip || 0);
    if (m.k === 'team' && chat) {
      chat.team = m.team; const me = chat.helper && m.team.find((h) => chat.id.endsWith(`:${h.id}`));
      if (me && (chat.busy !== (me.state === 'busy') || chat.asking !== me.asking)) { chat.busy = me.state === 'busy'; chat.asking = me.asking; chat.items.forEach((it, i) => { if (it.r === 't' && it.ok === null) draw(i); }); settle(); } else drawTeam();
    }
    if (m.k === 'item' && chat) {
      m.i -= skip; if (m.i < 0) return;
      chat.items[m.i] = m.item;
      if (m.item.r === 'u') stick = true;
      if (m.i === 0 && !nodes[0]) { $('log').replaceChildren(); paintHello = null; }
      clearTail(); draw(m.i); settle();
    }
    if (m.k === 'text' && chat?.items[m.i]) { chat.items[m.i].t += m.d; soon(m.i); }
  };
}
// closed while out of sight, so the PC knows to send notifications instead
document.addEventListener('visibilitychange', () => { if (document.hidden) { source?.close(); source = null; } else if (!$('app').hidden) connect(); });
navigator.serviceWorker?.register('/sw.js').catch((e) => console.error('notifications:', e.message));
navigator.serviceWorker?.addEventListener('message', (e) => { const id = e.data?.go; if (!id || $('app').hidden) return; hideScreen(); if (lookup(id)) go(id); else { history.replaceState(null, '', `#${id}`); enter(); } });

// ---------- places: a chat, the screen, settings ----------
function show(where) {
  place = where;
  for (const id of ['room', 'pc', 'config']) $(id).hidden = id !== where;
  $('go-screen').setAttribute('aria-current', where === 'pc' ? 'page' : 'false'); $('go-config').setAttribute('aria-current', where === 'config' ? 'page' : 'false');
  if (where === 'pc') showScreen(); else hideScreen();
  if (where === 'config') showConfig();
  if (where === 'room') { moth.wake(); cat.wake(); } else { moth.hide(); cat.hide(); }
  history.replaceState(null, '', where === 'pc' ? '#screen' : where === 'config' ? '#settings' : chat?.id ? `#${chat.id}` : location.pathname);
  menu(false); drawList();
}
$('go-screen').onclick = () => show('pc');
$('go-config').onclick = () => show('config');
$('go-files').onclick = () => { menu(false); browse({ onUse: usePath }); };
// a helper isn't in the list: it belongs to its lead's chat
function lookup(id) {
  const lead = /^h:([0-9a-f-]{36}):/.exec(id || '')?.[1]; if (!lead) return [...agents, ...chats].find((x) => x.id === id);
  return chats.some((x) => x.id === lead) ? { id, helper: true, lead, title: chat?.team?.find((h) => id.endsWith(`:${h.id}`))?.name || chat?.title || 'Helper' } : undefined;
}
function go(id, stay, at = -1) {
  const c = lookup(id), left = stay && chat ? { text: $('text').value, tray } : null;
  if (left) dropDraft(draftKey());
  forget();
  chat = c ? { ...c, items: [], ...(c.helper && { team: chat?.team }) } : null; jump = at; loadDraft(); drawTeam();
  if (left && !$('text').value && !tray.length) { $('text').value = left.text; tray = left.tray; drawTray(); grow(); } // that chat is gone, but not what was being typed
  if (!c) opts = fresh();
  stick = true; $('send-error').textContent = '';
  if (!c) drawAll(); else { $('log').replaceChildren(); nodes = []; }
  if (stay && place !== 'room') drawList(); else show('room');
  connect();
  if (!touch.matches && place === 'room') $('text').focus();
}

// ---------- composer ----------
let tray = [], sending = false; // tray: { path, node }
// Each chat keeps its own draft. The text also outlives the page, which phones close whenever they like.
const trays = new Map(), draftKey = () => `draft:${chat?.id || 'new'}`;
const store = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* private mode */ } };
const dropDraft = (k) => { store(k, ''); trays.delete(k); };
function loadDraft() { let t = ''; try { t = localStorage.getItem(draftKey()) || ''; } catch { /* private mode */ } $('text').value = t; tray = trays.get(draftKey()) || []; drawTray(); grow(); }
const takesMore = () => Boolean(chat?.agent || chat?.helper) || kindOf(chat?.model) === 'claude'; // these read messages while they work
function goButton() {
  const busy = Boolean(chat?.busy) && !(takesMore() && ($('text').value.trim() || tray.length)), b = $('go');
  $('halt').hidden = !chat?.busy || busy;
  b.classList.toggle('stop', busy); b.setAttribute('aria-label', busy ? 'Stop' : 'Send');
  b.disabled = sending || (!busy && (tray.some((f) => !f.path) || (!$('text').value.trim() && !tray.length)));
}
function grow() { const t = $('text'); t.style.height = 'auto'; t.style.height = `${t.scrollHeight}px`; store(draftKey(), t.value); goButton(); hints(); }
function usePath(path) {
  if (place !== 'room') show('room');
  const t = $('text'); t.value = `${t.value}${t.value && !/\s$/.test(t.value) ? ' ' : ''}\`${path}\` `; grow(); t.focus();
}
// part of a message, as a short quote to answer under
function quote(part) {
  const t = $('text'), q = part.replace(/\s+/g, ' ').trim();
  t.value = `${t.value}${t.value && !t.value.endsWith('\n') ? '\n' : ''}> ${q.length > 160 ? `${q.slice(0, 158).trimEnd()}…` : q}\n`;
  grow(); t.focus(); t.setSelectionRange(t.value.length, t.value.length); t.scrollTop = t.scrollHeight;
}
holds($('log'), (node) => chat?.items[nodes.indexOf(node)]?.t, quote);
function hints() {
  const m = /^\/([\w:.-]*)$/.exec($('text').value), hits = m && !chat?.helper && kindOf(opts.model) === 'claude' ? commands.filter((c) => c.toLowerCase().includes(m[1].toLowerCase())).slice(0, 30) : [];
  $('hints').hidden = !hits.length;
  $('hints').replaceChildren(...hits.map((c) => button('', `/${c}`, () => { $('text').value = `/${c} `; grow(); $('text').focus(); })));
}
async function addFiles(files) {
  for (let file of files) {
    // Claude can't read iPhone HEIC photos, so send those as JPEG
    if (/hei[cf]$/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
      try {
        const pic = await createImageBitmap(file), c = el('canvas'); c.width = pic.width; c.height = pic.height; c.getContext('2d').drawImage(pic, 0, 0);
        const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', .9)); if (blob) file = new File([blob], file.name.replace(/\.\w+$/, '.jpg'), { type: 'image/jpeg' });
      } catch { /* send the original */ }
    }
    const f = { path: '' }, note = el('em', '', '0%'), up = sendFile(file, (t) => { note.textContent = t; });
    f.node = el('div', 'chip-file', el('span', '', file.name), note, button('icon', `Remove ${file.name}`, () => { up.stop(); tray = tray.filter((x) => x !== f); drawTray(); }, 'x'));
    up.done.then((r) => { f.path = r.path; note.textContent = ''; }, (e) => { note.textContent = e.message; f.node.classList.add('bad'); }).finally(goButton);
    tray.push(f); drawTray();
  }
}
function drawTray() { trays.set(draftKey(), tray); $('tray').replaceChildren(...tray.map((f) => f.node)); $('tray').hidden = !tray.length; goButton(); }
$('attach').onclick = () => $('pick').click();
$('pick').onchange = () => { addFiles([...$('pick').files]); $('pick').value = ''; };
$('text').addEventListener('paste', (e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); addFiles(f); } });
const box = document.querySelector('.box');
$('room').addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); box.classList.add('drop'); } });
$('room').addEventListener('dragleave', (e) => { if (!$('room').contains(e.relatedTarget)) box.classList.remove('drop'); });
$('room').addEventListener('drop', (e) => { box.classList.remove('drop'); if (e.dataTransfer.files.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });
$('text').addEventListener('input', grow);
$('text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch.matches) { e.preventDefault(); if (!$('go').classList.contains('stop') && !$('go').disabled) $('compose').requestSubmit(); }
});
async function halt() {
  $('go').disabled = $('halt').disabled = true;
  try { if (chat.agent) await api('/api/agents/keys', 'POST', { id: chat.id, keys: ['esc'] }); else if (chat.helper) await api(`/api/chats/${chat.lead}/helpers`, 'POST', { id: chat.id.split(':')[2], stop: true }); else await api(`/api/chats/${chat.id}/stop`, 'POST', {}); } catch (x) { $('send-error').textContent = x.message; goButton(); }
  $('halt').disabled = false;
}
$('halt').onclick = halt;
$('compose').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (sending) return;
  $('send-error').textContent = '';
  if ($('go').classList.contains('stop')) return halt();
  const text = $('text').value, files = tray.map((f) => f.path);
  if ((!text.trim() && !files.length) || files.includes('')) return;
  const from = draftKey(), here = () => draftKey() === from, late = chat?.helper ? 'Sent. The lead passes it on.' : chat?.busy && (chat.asking ? 'Sent. It still needs your answer above first.' : 'Sent. It reads this at its next step.');
  const sent = () => { dropDraft(from); if (here()) { $('text').value = $('text').value.replace(text, ''); tray = tray.filter((f) => !files.includes(f.path)); drawTray(); } if (late) toast(late); }; // what was typed meanwhile stays
  sending = true; stick = true; goButton();
  try {
    if (chat?.agent) { await api('/api/agents/send', 'POST', { id: chat.id, text, files }); sent(); sending = false; return grow(); }
    if (chat?.helper) { await api(`/api/chats/${chat.lead}/helpers`, 'POST', { id: chat.id.split(':')[2], text, files }); sent(); sending = false; return grow(); }
    const { id } = await api('/api/send', 'POST', { chat: chat?.id, text, files, ...opts }); sent();
    if (!chat && here()) { chat = { id, title: '', ...opts, busy: true, items: [] }; history.replaceState(null, '', `#${id}`); connect(); }
    if (!commands.length) setTimeout(loadCommands, 15_000);
  } catch (x) { $('send-error').textContent = x.message; }
  sending = false; grow();
});
async function loadCommands() { try { ({ commands, home } = await api('/api/commands')); drawOptions(); } catch { /* suggestions are optional */ } }

// ---------- options for this chat ----------
const nameOf = (list, id) => list.find((x) => x[0] === id)?.[1] || id;
function drawOptions() {
  if (chat?.agent || chat?.helper) { $('options-name').textContent = chat.agent ? 'Terminal' : 'Swarm'; return; }
  const own = kindOf(opts.model) !== 'claude', bits = opts.model === 'default' ? [] : [modelName(opts.model)];
  if (own && !OWN_MODES.some((x) => x[0] === opts.mode)) opts.mode = 'default';
  if (!own && opts.effort !== 'default') bits.push(nameOf(EFFORTS, opts.effort));
  if (opts.mode !== (own ? 'default' : 'auto')) bits.push(nameOf(own ? OWN_MODES : MODES, opts.mode));
  $('options-name').textContent = bits.join(' · ') || 'Options';
}
// what a terminal session shows right now, with the keys to answer it
function terminalSheet() {
  const id = chat.id, pre = el('pre', 'term'), keys = el('div', 'actions'), box = sheet(chat.title, el('p', 'lead', 'The live terminal. Use the keys to answer a question or a permission prompt.'), pre, keys);
  let on = true; box.d.addEventListener('close', () => { on = false; });
  const look = async () => { try { const { rows } = await api(`/api/agents/screen?id=${encodeURIComponent(id)}`), t = rows.join('\n'); if (pre.textContent !== t) { const low = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40; pre.textContent = t; if (low) pre.scrollTop = pre.scrollHeight; } } catch (e) { pre.textContent = e.message; } };
  (async () => { while (on) { if (!document.hidden) await look(); await new Promise((r) => setTimeout(r, 1200)); } })();
  for (const [t, k] of [['Enter', 'enter'], ['Esc', 'esc'], ['↑', 'up'], ['↓', 'down'], ['←', 'left'], ['→', 'right'], ['Tab', 'tab'], ['Space', 'space'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['Change mode', 'shift+tab']]) keys.append(button('quiet', t, async () => { try { await api('/api/agents/keys', 'POST', { id, keys: [k] }); setTimeout(look, 250); } catch (e) { toast(e.message, true); } }));
}
$('options').onclick = () => {
  if (chat?.agent) return terminalSheet();
  if (chat?.helper) return $('board').onclick();
  const put = async (k, v) => {
    if (v === 'bypassPermissions' && !await confirmBox(`Let ${kindOf(opts.model) === 'claude' ? 'Claude' : 'this model'} do anything on the PC without asking or being checked? This stays on for this chat until you change it.`, 'Never ask')) return false;
    if (chat) { try { await api(`/api/chats/${chat.id}/options`, 'POST', { [k]: v }); } catch (e) { toast(e.message, true); return false; } }
    opts[k] = v; if (chat) chat[k] = v;
    drawOptions();
  };
  const part = (t, ...kids) => el('section', '', el('h3', '', t), ...kids), where = el('p', 'path', opts.cwd || home || 'Your home folder');
  const own = kindOf(opts.model) !== 'claude';
  const parts = [part('Model', modelList(opts.model, async (v) => {
    const was = kindOf(opts.model); if (await put('model', v) === false) return false;
    if (kindOf(v) !== was) { opts.mode = own ? 'auto' : 'default'; drawOptions(); box.close(); $('options').onclick(); }
    if (!chat) drawAll();
  }, chat && kindOf(chat.model)))];
  if (!own) parts.push(part('Effort', choices('Effort', EFFORTS, opts.effort, (v) => put('effort', v), 3)));
  const folder = part('Folder it works in', where);
  if (!chat) folder.append(button('quiet', 'Choose a folder', () => browse({ start: opts.cwd || home, pick: (p) => { opts.cwd = p; where.textContent = p; } })));
  parts.push(folder, part('Permission', choices('Permission', own ? OWN_MODES : MODES, opts.mode, (v) => put('mode', v), 1)));
  if (chat) {
    const name = el('input', 'field'); name.value = chat.title; name.maxLength = 70; name.setAttribute('aria-label', 'Chat name');
    const own = async (b, done) => { try { await api(`/api/chats/${chat.id}/options`, 'POST', b); toast(done); box.close(); } catch (e) { toast(e.message, true); } };
    const section = part('Name', el('div', 'inline', name, button('quiet', 'Rename', () => own({ title: name.value }, 'Renamed. This name stays.'))));
    if (ai.naming) { section.append(el('p', '', chat.named ? 'You named this one, so it stays.' : 'It names itself after what it works on. Type your own to keep it.')); if (chat.named) section.append(button('quiet', 'Let it name itself', () => own({ selfName: true }, 'It picks a name in a moment.'))); }
    parts.unshift(section);
    parts.push(el('section', '', button('danger', 'Delete chat', async () => { if (await askDelete(chat)) box.close(); })));
  }
  const box = sheet(chat ? 'This chat' : 'New chat', ...parts);
};

// ---------- side panel, by button or by swiping ----------
const side = $('side'), narrow = matchMedia('(max-width: 800px), (max-height: 500px)');
function menu(open) {
  if (open) document.activeElement?.blur(); // puts the keyboard away
  $('app').classList.toggle('menu', open); }
for (const b of document.querySelectorAll('.menu.icon')) b.onclick = () => { menu(true); drawList(); };
$('shade').onclick = () => menu(false);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { menu(false); $('hints').hidden = true; } });
$('new').onclick = () => go(null);
const opened = () => $('app').classList.contains('menu');
swipe($('app'), {
  start(d, e) {
    if (!narrow.matches || e.target.closest('pre, .table, #keys, #tabs, #stage, textarea, .field') || (e.target.closest('.row') && d < 0)) return false;
    if (opened() ? d > 0 : d < 0) return false;
    if (!opened()) drawList();
    side.style.transition = $('shade').style.transition = 'none'; side.style.visibility = 'visible';
    return true;
  },
  move(d) { const w = side.offsetWidth, x = Math.max(-w, Math.min(0, (opened() ? 0 : -w) + d)); side.style.transform = `translateX(${x}px)`; $('shade').style.opacity = 1 + x / w; },
  end(d, v) {
    const w = side.offsetWidth, was = opened(), open = Math.abs(v) > .4 ? v > 0 : was ? d > -w * .35 : d > w * .35;
    side.style.transition = side.style.transform = side.style.visibility = $('shade').style.transition = $('shade').style.opacity = '';
    menu(open);
  },
});

// ---------- the moth: rests on the message box, flies to whatever Claude is writing ----------
const top = () => document.body.getBoundingClientRect().top; // the page itself can be moved by the phone's keyboard
const moth = (() => {
  const m = $('moth'); let x = 0, y = 0, vx = 0, vy = 0, raf = 0, last = 0, scare = 0, placed = false;
  function light() {
    if (chat?.busy) {
      const n = $('log').querySelector('.live > :last-child') || $('log').querySelector('.wait');
      const r = n?.getBoundingClientRect(), view = $('scroll').getBoundingClientRect();
      if (r && r.bottom > view.top + 20 && r.bottom < view.bottom + 30) {
        const text = document.createRange(); text.selectNodeContents(n);
        const end = [...text.getClientRects()].at(-1) || r; // where the last word stops
        return [Math.min(end.right + 20, view.right - 20), end.bottom - 13];
      }
    }
    const b = box.getBoundingClientRect();
    return [b.left + 34, b.top - 9];
  }
  function tick(t) {
    const dt = Math.min((t - last) / 1000 || .016, .05); last = t;
    const [lx, ly] = light(), away = scare > t;
    const tx = lx + (away ? Math.sin(t / 170) * 90 + 60 : 0), ty = ly - (away ? 90 + Math.cos(t / 130) * 50 : 0);
    const far = Math.hypot(tx - x, ty - y), wob = Math.min(far / 30, 1);
    vx += ((tx - x) * 26 - vx * 7 + Math.sin(t / 90) * 900 * wob) * dt;
    vy += ((ty - y) * 26 - vy * 7 + Math.cos(t / 70) * 1100 * wob) * dt;
    x += vx * dt; y += vy * dt;
    x = Math.max(16, Math.min(innerWidth - 16, x));
    const rest = !away && far < 1.5 && Math.hypot(vx, vy) < 12;
    if (rest) { x = tx; y = ty; vx = vy = 0; }
    m.classList.toggle('fly', !rest);
    m.style.transform = `translate(${x}px, ${y - top()}px) rotate(${rest ? -14 : Math.max(-35, Math.min(35, vx / 9))}deg)`;
    raf = rest || m.hidden ? 0 : requestAnimationFrame(tick);
  }
  function wake() {
    if ($('app').hidden || $('room').hidden) return;
    m.hidden = !$('tray').hidden || !$('hints').hidden; // those sit where it rests
    if (m.hidden) return;
    if (!placed || still.matches) { [x, y] = light(); vx = vy = 0; placed = true; m.style.transform = `translate(${x}px, ${y - top()}px) rotate(-14deg)`; if (still.matches) return; }
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
  }
  m.onclick = () => { if (!still.matches) { scare = performance.now() + 1500; wake(); } };
  addEventListener('resize', wake);
  return { wake, hide() { m.hidden = true; placed = false; }, at: () => (m.hidden ? null : { x, y }), scare() { if (scare < performance.now()) { scare = performance.now() + 1500; wake(); } } };
})();
const cat = makeCat({
  floor() { const r = box.getBoundingClientRect(), up = [$('hints'), $('tray')].find((n) => !n.hidden); return { left: r.left, right: r.right, y: up ? up.getBoundingClientRect().top : r.top }; },
  moth: () => moth.at(), scareMoth: () => moth.scare(),
});
new ResizeObserver(() => moth.wake()).observe($('compose'));
// The iPhone keyboard covers the page and pushes it up. Keep the app exactly in the part that is left.
function makeRoom() {
  const v = visualViewport, r = document.documentElement; if (!v || v.scale > 1.01) return;
  // after the keyboard closes iPhones can keep reporting the short height, so it only counts while something is being typed into
  if (!document.activeElement?.matches('input, textarea')) { for (const k of ['--vh', '--vt', '--kb']) r.style.removeProperty(k); r.classList.remove('typing'); return; }
  r.style.setProperty('--vh', `${v.height}px`); r.style.setProperty('--vt', `${v.offsetTop}px`); r.style.setProperty('--kb', `${Math.max(0, innerHeight - v.height - v.offsetTop)}px`);
  r.classList.toggle('typing', innerHeight - v.height > 120);
  if (scrollY) scrollTo(0, 0);
  if (stick && !$('room').hidden) $('scroll').scrollTop = $('scroll').scrollHeight;
}
for (const e of ['resize', 'scroll']) visualViewport?.addEventListener(e, makeRoom);
addEventListener('focusin', makeRoom); addEventListener('focusout', () => setTimeout(makeRoom, 50));
makeRoom();
// the cat is pinned to the box by a per-frame read; under reduced motion that loop stops, so re-place it when the viewport moves (phone keyboard)
const refloat = () => { if (!$('cat').hidden) cat.wake(); };
addEventListener('resize', refloat);
for (const e of ['resize', 'scroll']) visualViewport?.addEventListener(e, refloat);
new ResizeObserver(refloat).observe($('compose'));

// ---------- sign in ----------
let setup = false;
async function gate() {
  source?.close(); source = null; moth.hide(); cat.hide(); hideScreen();
  navigator.clearAppBadge?.().catch(() => {});
  for (const d of document.querySelectorAll('dialog')) d.close();
  let me; try { me = await api('/api/me'); } catch { me = { needsSetup: false, down: true }; }
  if (me.signedIn) return enter();
  setup = Boolean(me.needsSetup);
  const locked = setup && !me.canSetUp;
  $('gate-text').textContent = me.down ? "Can't reach the PC. Check the VPN, then reload." : locked ? 'No password yet. Open this page on the PC itself to choose one.' : setup ? 'Choose a password. Anyone who has it can use this PC, so make it a long one.' : 'Your PC, from your phone.';
  $('gate-form').hidden = locked;
  $('pw').autocomplete = setup ? 'new-password' : 'current-password';
  $('pw2-row').hidden = !setup; $('pw2').required = setup;
  $('gate-go').textContent = setup ? 'Set password' : 'Come in';
  $('app').hidden = true; $('gate').hidden = false;
  if (!locked && !touch.matches) $('pw').focus();
}
whenSignedOut(gate);
onSignOut(async () => { try { await api('/api/logout', 'POST', {}); try { for (const k of Object.keys(localStorage)) if (k.startsWith('draft:')) localStorage.removeItem(k); } catch { /* private mode */ } trays.clear(); gate(); } catch (e) { toast(e.message, true); } });
$('gate-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('gate-error').textContent = '';
  if (setup && $('pw').value !== $('pw2').value) { $('gate-error').textContent = "Those two don't match."; return; }
  $('gate-go').disabled = true;
  try { await api(setup ? '/api/setup' : '/api/login', 'POST', { password: $('pw').value }); $('pw').value = $('pw2').value = ''; enter(); } catch (x) { $('gate-error').textContent = x.message; }
  $('gate-go').disabled = false;
});
// Settings and the first visit share these pages
async function chooseAi() {
  hideScreen(); moth.hide(); cat.hide(); $('app').hidden = true;
  await setUpAi();
  $('app').hidden = false; opts = fresh(); $('app').classList.toggle('no-ai', !anyAi()); $('new-swarm').hidden = !ai.claude;
}
onChangeAi(async () => { await chooseAi(); if (chat) go(null, true); show('config'); });
async function enter() {
  $('gate').hidden = true;
  try { await loadAi(); } catch (e) { toast(e.message, true); }
  if (!ai.set) await chooseAi();
  opts = fresh(); $('app').classList.toggle('no-ai', !anyAi()); $('new-swarm').hidden = !ai.claude; $('app').hidden = false;
  const at = location.hash.slice(1);
  chat = /^((s:)?[0-9a-f-]{36}|h:[0-9a-f-]{36}:\w+)$/.test(at) ? { id: at, title: '', busy: false, items: [], agent: at.startsWith('s:'), ...(at.startsWith('h:') && { helper: true, lead: at.split(':')[1] }) } : null;
  if (!chat) drawAll();
  show(at === 'screen' || (!anyAi() && at !== 'settings') ? 'pc' : at === 'settings' ? 'config' : 'room');
  loadDraft(); connect(); loadCommands();
}
gate();
