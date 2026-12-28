// What answers the chats: Claude Code, models on this PC, a service with a key, or nothing. Asked once, changed in Settings.
import { $, api, button, el, toast } from './core.js';

export let ai = { set: true, claude: true, found: true, local: '', api: '', model: 'default', models: {}, problems: {}, servers: [] };
export const change = async (b, path = '/api/ai') => { ai = await api(path, 'POST', b); return ai; };
export const loadAi = async () => { ai = await api('/api/ai'); return ai; };
export const kindOf = (model) => /^(local|api):/.exec(model || '')?.[1] || 'claude';
export const anyAi = () => ai.claude || Boolean(ai.local || ai.api);
const CLAUDE = [['default', 'Default'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];
export const modelName = (m) => CLAUDE.find((x) => x[0] === m)?.[1] || m.replace(/^(local|api):/, '');
const LOCAL = [['http://127.0.0.1:11434/v1', 'Ollama'], ['http://127.0.0.1:1234/v1', 'LM Studio']];
const SERVICES = [['https://api.openai.com/v1', 'OpenAI'], ['https://openrouter.ai/api/v1', 'OpenRouter'], ['https://api.anthropic.com/v1', 'Anthropic'], ['https://generativelanguage.googleapis.com/v1beta/openai', 'Google']];
const placeName = (url) => [...LOCAL, ...SERVICES].find((x) => x[0] === url)?.[1] || url.replace(/^https?:\/\//, '');

/** A list of every model that is set up. `only` keeps a chat with the kind it started on. */
export function modelList(value, onpick, only) {
  const f = el('select', 'field'); f.setAttribute('aria-label', 'Model');
  const group = (kind, name, all) => { if ((only && only !== kind) || !all?.length) return; const g = el('optgroup'); g.label = name; for (const [id, t] of all) { const o = el('option', '', t); o.value = id; g.append(o); } f.append(g); };
  if (ai.claude) group('claude', 'Claude Code', CLAUDE);
  for (const [kind, url] of [['local', ai.local], ['api', ai.api]]) if (url) group(kind, placeName(url), ai.models[kind]?.map((m) => [`${kind}:${m}`, m]));
  if (value && ![...f.options].some((o) => o.value === value)) { const o = el('option', '', modelName(value)); o.value = value; f.prepend(o); }
  f.value = value || f.options[0]?.value || '';
  f.onchange = async () => { if (await onpick(f.value) === false) f.value = value; else value = f.value; };
  return f;
}

/** The part on the Housecall page of Settings. */
export function aiPart(change) {
  const on = [ai.claude && 'Claude Code', ai.local && `${placeName(ai.local)} on this PC`, ai.api && `${placeName(ai.api)} with your key`].filter(Boolean);
  return [el('h3', '', 'AI'), el('p', 'lead', on.length ? `Your chats can use ${on.join(', ')}. New ones start with ${ai.model === 'default' ? "Claude's default model" : modelName(ai.model)}.` : 'Off. Housecall is only your screen and files.'),
    ...Object.values(ai.problems).map((p) => el('p', 'error', p)), el('div', 'actions', button('quiet', on.length ? 'Change' : 'Turn it on', change))];
}

/** Walks through the choice. Resolves once it is saved, or when it is left with nothing changed. */
export function setUpAi() {
  return new Promise((finish) => {
    const box = $('start-in'), first = !ai.set, picked = new Set(first ? (ai.found ? ['claude'] : []) : [ai.claude && 'claude', ai.local && 'local', ai.api && 'api'].filter(Boolean));
    if (!first && !picked.size) picked.add('none');
    const close = () => { $('start').hidden = true; finish(); };
    const page = (title, about, body, next, back) => {
      const err = el('p', 'error'), go = button('main', next.name, async () => {
        go.disabled = true; go.textContent = next.wait || next.name; err.textContent = '';
        try { await next.run(); } catch (e) { err.textContent = e.message; }
        go.disabled = false; go.textContent = next.name;
      });
      err.setAttribute('role', 'alert');
      const head = el('h1', '', title); head.tabIndex = -1;
      box.replaceChildren(head, el('p', 'lead', about), ...body, err, el('div', 'actions', go, back ? button('quiet', back.name || 'Back', back.run) : null));
      $('start').scrollTop = 0; head.focus({ preventScroll: true });
    };
    const save = async (b) => { ai = await api('/api/ai', 'POST', b); };

    function choose() {
      const opts = [['claude', 'Claude Code', ai.found ? 'It works in your folders and uses your tools. Found on this PC.' : "It works in your folders and uses your tools. It isn't on this PC yet, so install it and sign in first."],
        ['local', 'Models on this PC', 'Ollama, LM Studio or another model server. Your chats stay on this PC.'],
        ['api', 'A service with an API key', 'OpenAI, OpenRouter, Anthropic, Google or another one. They get what you write and the files the model reads.'],
        ['none', 'No AI', 'Just the screen and your files.']];
      const group = el('div', 'picks'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'What answers your chats');
      const paint = () => { for (const b of group.children) b.setAttribute('aria-checked', picked.has(b.dataset.id)); };
      for (const [id, name, about] of opts) {
        const b = button('pick', name, () => {
          if (picked.has(id)) picked.delete(id); else { if (id === 'none') picked.clear(); else picked.delete('none'); picked.add(id); }
          paint();
        });
        b.dataset.id = id; b.setAttribute('role', 'checkbox'); b.append(el('small', '', about)); group.append(b);
      }
      paint();
      page(first ? 'What will you use here?' : 'What answers your chats?', `Pick as many as you like.${first ? ' You can change this in Settings.' : ''}`, [group], { name: 'Continue', run: async () => { if (!picked.size) throw new Error('Pick at least one.'); await step(['local', 'api'].filter((k) => picked.has(k))); } }, first ? null : { name: 'Cancel', run: close });
    }

    // one page for each kind that needs an address, then the model
    async function step(left) {
      if (!left.length) return last();
      const kind = left[0], local = kind === 'local', closed = !local && !(await api('/api/home')).keySafe, known = local ? LOCAL : SERVICES, have = ai[kind];
      const url = el('input', 'field'), key = el('input', 'field'), chips = el('div', 'chips'); url.value = have || known[0][0];
      url.inputMode = 'url'; url.autocapitalize = 'off'; url.spellcheck = false; url.setAttribute('aria-label', 'Address');
      key.type = 'password'; key.autocomplete = 'off'; key.placeholder = have ? 'Saved. Paste a new one to replace it' : 'API key'; key.setAttribute('aria-label', 'API key');
      chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', local ? 'Model server' : 'Service');
      const paint = () => { for (const b of chips.children) b.setAttribute('aria-checked', b.dataset.url === url.value || (!b.dataset.url && !known.some((x) => x[0] === url.value))); };
      for (const [u, name] of [...known, ['', 'Another']]) { const b = button('chip', name, () => { url.value = u; paint(); if (!u) url.focus(); }); b.dataset.url = u; b.setAttribute('role', 'radio'); chips.append(b); }
      chips.setAttribute('role', 'radiogroup'); url.oninput = paint; paint();
      page(local ? 'Where do your models run?' : 'Which service?', local ? 'Start the model server on the PC first. Any server that speaks the OpenAI format works.' : 'The key is saved in your Windows account on the PC and only goes to this service.', closed ? [el('p', 'error', `This connection isn't encrypted, so don't type a key here. Open Housecall on the PC itself, at http://localhost:8470, or over https.${have ? ' The key you saved still works.' : ''}`)] : [chips, el('div', 'stack', url, local ? null : key)], {
        name: closed ? (have ? 'Keep the saved key' : 'Skip this one') : 'Connect', wait: 'Connecting',
        run: async () => {
          if (closed) { if (!have) { picked.delete('api'); if (!picked.size) throw new Error('Nothing else is picked. Go back and choose something else for now.'); } return step(left.slice(1)); } // before anything is sent
          if (local) { ai = await api('/api/ai', 'POST', { local: url.value.trim() || '-' }); if (!ai.models.local?.length) throw new Error('It answered, but has no models yet. Download one, then connect again.'); } else if (key.value.trim() || url.value.trim() !== have) ai = await api('/api/ai/key', 'POST', { url: url.value, key: key.value });
          await step(left.slice(1));
        },
      }, { run: choose });
    }

    async function last() {
      const claude = picked.has('claude'), off = { claude, ...(!picked.has('local') && { local: '' }), ...(!picked.has('api') && { api: false }) };
      if (claude && picked.size === 1) { await save({ ...off, ...(kindOf(ai.model) !== 'claude' && { model: 'default' }) }); return close(); }
      if (picked.has('none')) { await save(off); return close(); }
      const was = ai; ai = { ...ai, claude, local: picked.has('local') ? ai.local : '', api: picked.has('api') ? ai.api : '' };
      const keep = picked.has(kindOf(ai.model)) && ai.model !== '' && !(first && !claude), f = modelList(keep ? ai.model : '', () => {});
      ai = was;
      page('Which model first?', 'New chats start with this one. You can switch in each chat.', [f], { name: 'Done', wait: 'Saving', run: async () => { await save({ ...off, model: f.value }); toast('Your chats are ready.'); close(); } }, { run: choose });
    }
    $('start').hidden = false; choose();
  });
}
