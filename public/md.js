// Markdown to safe HTML. Everything is escaped first, so a reply can never add its own tags.
const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// a bare address is mostly noise on a phone, so its middle goes. The link still holds all of it.
const brief = (u) => { const t = u.replace(/^https?:\/\/(www\.)?/, ''); return t.length > 44 ? `${t.slice(0, 28)}…${t.slice(-13)}` : t; };

function inline(raw) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  let s = raw.replace(/\u0000/g, '')
    .replace(/(`+)(.+?)\1(?!`)/g, (_, t, code) => hold(/^[A-Za-z]:[\\/][^*?"<>|]*\.\w{1,10}$/.test(code.trim()) ? `<code class="path-link" role="button" tabindex="0">${esc(code.trim())}</code>` : `<code>${esc(code.trim())}</code>`))
    .replace(/!?\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>`))
    .replace(/https?:\/\/[^\s<>()\u0000]+[^\s<>()\u0000.,;:!?'"*]/g, (u) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="${esc(u)}">${esc(brief(u))}</a>`));
  s = esc(s)
    .replace(/\*\*(?=\S)(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*(?=[^\s*])(.+?)\*(?![\w*])/g, '$1<em>$2</em>')
    .replace(/~~(.+?)~~/g, '<del>$1</del>');
  while (/\u0000\d+\u0000/.test(s)) s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[i]);
  return s;
}

const cells = (row) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, '|')));
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

export function md(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  let html = '', i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { i++; continue; }
    if ((m = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(line))) {
      const code = []; i++;
      while (i < lines.length && !lines[i].trim().startsWith(m[1])) code.push(lines[i++]);
      i++;
      html += `<div class="code"><div class="code-top"><span>${esc(m[2] || 'text')}</span><button type="button" class="copy">Copy</button></div><pre tabindex="0"><code>${esc(code.join('\n'))}</code></pre></div>`;
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      const n = Math.min(m[1].length + 1, 4); html += `<h${n}>${inline(m[2])}</h${n}>`; i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { html += '<hr>'; i++; }
    else if (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] || '') && lines[i + 1].includes('-')) {
      html += `<div class="table" tabindex="0"><table><thead><tr>${cells(line).map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>`; i += 2;
      while (i < lines.length && lines[i].includes('|')) html += `<tr>${cells(lines[i++]).map((c) => `<td>${c}</td>`).join('')}</tr>`;
      html += '</tbody></table></div>';
    } else if (/^\s*>/.test(line)) {
      const q = []; while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
      html += `<blockquote>${md(q.join('\n'))}</blockquote>`;
    } else if (ITEM.test(line)) {
      const rows = [];
      while (i < lines.length) {
        const it = ITEM.exec(lines[i]);
        if (it) rows.push({ d: it[1].length, o: /\d/.test(it[2]), n: parseInt(it[2], 10), t: it[3] });
        else if (lines[i].trim() && /^\s{2,}/.test(lines[i])) rows.at(-1).t += '\n' + lines[i].trim();
        else if (lines[i].trim() || !ITEM.test(lines[i + 1] || '')) break;
        i++;
      }
      html += items(rows);
    } else {
      const p = [line]; i++;
      while (i < lines.length && lines[i].trim() && !/^\s*(`{3,}|~{3,}|#{1,6}\s|>)/.test(lines[i]) && !ITEM.test(lines[i])) p.push(lines[i++]);
      html += `<p>${p.map(inline).join('<br>')}</p>`;
    }
  }
  return html;
}

function items(rows) {
  let out = '', i = 0;
  while (i < rows.length) {
    const { d, o, n } = rows[i], tag = o ? 'ol' : 'ul';
    out += o && n !== 1 ? `<ol start="${n}">` : `<${tag}>`;
    while (i < rows.length && rows[i].d >= d && rows[i].o === o) {
      const body = rows[i++].t.split('\n').map(inline).join('<br>'), kids = [];
      while (i < rows.length && rows[i].d > d) kids.push(rows[i++]);
      out += `<li>${body}${kids.length ? items(kids) : ''}</li>`;
    }
    out += `</${tag}>`;
  }
  return out;
}
