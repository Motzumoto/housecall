// Browse the PC's folders: open or download a file, hand it to Claude, or pick a folder for a chat.
import { api, button, el, fileUrl, icon, isPicture, sheet, size } from './core.js';

const remembered = () => { try { return localStorage.getItem('folder') || ''; } catch { return ''; } };
const canView = (n) => isPicture(n) || /\.(pdf|mp4|mov|mp3|txt|log|md)$/i.test(n);

const day = (t) => { const d = new Date(t); return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }); };

export function openFile(path, onUse) {
  const name = path.split(/[\\/]/).pop();
  const box = sheet(name);
  if (isPicture(name)) { const i = el('img', 'peek'); i.alt = name; i.src = fileUrl(path, true); i.onerror = () => i.replaceWith(el('p', 'error', "That picture couldn't be opened.")); box.inside.append(i); }
  const row = el('div', 'actions');
  const link = (text, view, cls) => { const a = el('a', cls, text); a.href = fileUrl(path, view); if (view) { a.target = '_blank'; a.rel = 'noopener'; } else a.download = name; return a; };
  if (canView(name) && !isPicture(name)) row.append(link('Open', true, 'main'));
  row.append(link('Download', false, 'quiet'));
  if (onUse) row.append(button('quiet', 'Use in this chat', () => { box.close(); onUse(path); }));
  box.inside.append(el('p', 'path', path), row);
}

export function browse({ pick, onUse, start }) {
  const box = sheet(pick ? 'Choose a folder' : 'Files on the PC');
  const where = el('nav', 'crumbs'), find = el('input', 'field'), list = el('div', 'files'), foot = el('div', 'actions');
  find.type = 'search'; find.placeholder = 'Find in this folder'; find.setAttribute('aria-label', 'Find in this folder');
  box.inside.append(where, find, list); if (pick) box.inside.append(foot);
  where.setAttribute('aria-label', 'Folders above this one');
  let now = null;
  function trail() {
    const names = now.path.split('\\').filter(Boolean);
    where.replaceChildren(...['This PC', ...names].map((name, i) => { const b = button('crumb', name, () => go(i ? names.slice(0, i).join('\\') + (i === 1 ? '\\' : '') : '')); if (i === names.length) b.setAttribute('aria-current', 'page'); return b; }));
    where.scrollLeft = where.scrollWidth;
  }
  function draw() {
    const want = find.value.trim().toLowerCase(), rows = [];
    if (now.up !== null) { const b = button('file', '', () => go(now.up)); b.append(icon('up'), el('span', '', 'Up a level')); rows.push(b); }
    const hits = now.items.filter((f) => (!pick || f.folder) && f.name.toLowerCase().includes(want));
    for (const f of hits.slice(0, 400)) {
      const b = button('file', '', () => (f.folder ? go(f.path) : openFile(f.path, onUse && ((p) => { box.close(); onUse(p); }))));
      b.append(icon(f.folder ? 'folder' : 'file'), el('span', '', f.name), el('small', '', f.folder ? '' : `${size(f.size)}, ${day(f.changed)}`));
      rows.push(b);
    }
    if (!hits.length) rows.push(el('p', 'none', want ? 'Nothing here has that name.' : pick ? 'No folders in here.' : 'This folder is empty.'));
    if (hits.length > 400) rows.push(el('p', 'none', `Showing 400 of ${hits.length}. Search to narrow it down.`));
    list.replaceChildren(...rows);
  }
  async function go(path) {
    try {
      now = await api(`/api/folder?path=${encodeURIComponent(path)}`);
      find.value = ''; trail(); draw(); list.scrollTop = 0;
      try { localStorage.setItem('folder', now.path); } catch { /* private mode */ }
      foot.replaceChildren(button('main', 'Use this folder', () => { box.close(); pick(now.path); })); foot.firstChild.disabled = !now.path;
    } catch (e) { if (path && !now) return go(''); list.replaceChildren(el('p', 'error', e.message), now ? button('quiet', 'Back', draw) : ''); }
  }
  find.oninput = draw;
  go(start || remembered());
}
