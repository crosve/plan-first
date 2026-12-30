'use strict';
/**
 * A small Markdown-to-HTML renderer for plan pages: headings, paragraphs, lists
 * (nested, numbered, checkboxes), tables, quotes, code, bold, italics and links.
 *
 * Everything is escaped before any markup is added, so text from a plan can
 * never become HTML or script. Only http(s) links are clickable; anything else
 * is shown as text.
 */

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function slug(s) {
  return (
    String(s)
      .toLowerCase()
      .replace(/<[^>]*>/g, '')
      .replace(/&[a-z0-9#]+;/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  );
}

/** Inline markup on one line of text. */
function inline(text) {
  const codes = [];
  // Code spans first, so nothing inside them is treated as markup.
  let s = String(text).replace(/\u0000/g, '').replace(/(`+)([^`]|[^`].*?[^`])\1(?!`)/g, (m, ticks, body) => {
    codes.push(`<code>${esc(body.trim() || body)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = esc(s);
  s = s.replace(/\[NEEDS ANSWER\]/gi, '<mark class="needs">NEEDS ANSWER</mark>');
  s = s.replace(/!?\[([^\]\n]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (m, label, url) => {
    if (/^https?:\/\//i.test(url)) return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    return `${label} (<code>${url}</code>)`;
  });
  s = s.replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__(?=\S)(.+?)(?<=\S)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*(?=\S)(.+?)(?<=\S)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_\w])_(?=\S)(.+?)(?<=\S)_(?![_\w])/g, '$1<em>$2</em>');
  s = s.replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => codes[Number(i)]);
}

const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const HR_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function indentOf(s) {
  return s.replace(/\t/g, '    ').match(/^ */)[0].length;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '`') {
      inCode = !inCode;
      cur += c;
    } else if (c === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function itemText(text) {
  const m = /^\[([ xX])\]\s+(.*)$/.exec(text);
  if (!m) return inline(text);
  const done = m[1] !== ' ';
  return `<span class="box${done ? ' done' : ''}" aria-label="${done ? 'done' : 'not done'}">${done ? '&#10003;' : ''}</span> ${inline(m[2])}`;
}

function renderList(lines) {
  let out = '';
  const stack = [];
  const close = () => {
    const top = stack.pop();
    out += `</li></${top.type}>`;
  };
  for (const line of lines) {
    const m = LIST_RE.exec(line);
    if (!m) {
      if (stack.length && line.trim()) out += `<br>${inline(line.trim())}`;
      continue;
    }
    const indent = indentOf(m[1]);
    const type = /\d/.test(m[2]) ? 'ol' : 'ul';
    while (stack.length && indent < stack[stack.length - 1].indent) close();
    const top = stack[stack.length - 1];
    if (top && indent === top.indent && top.type === type) {
      out += `</li><li>${itemText(m[3])}`;
      continue;
    }
    if (top && indent === top.indent) close();
    const start = type === 'ol' && parseInt(m[2], 10) !== 1 ? ` start="${parseInt(m[2], 10)}"` : '';
    out += `<${type}${start}><li>${itemText(m[3])}`;
    stack.push({ indent, type });
  }
  while (stack.length) close();
  return out;
}

/** Render a Markdown text. Headings are shifted down by `shift` levels (so a section's own ### becomes <h4>, say). */
function renderMarkdown(md, opts = {}) {
  const shift = opts.shift || 0;
  const lines = String(md)
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !(lines[i].trim().startsWith(fence[1][0].repeat(fence[1].length)) && FENCE_RE.test(lines[i]))) body.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const level = Math.min(6, h[1].length + shift);
      const html = inline(h[2]);
      out.push(`<h${level} id="${slug(html)}">${html}</h${level}>`);
      i++;
      continue;
    }
    if (HR_RE.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(splitRow(lines[i++]));
      const nonEmpty = rows.filter((r) => r.some((c) => c));
      out.push(
        '<div class="table"><table><thead><tr>' +
          head.map((c) => `<th>${inline(c)}</th>`).join('') +
          '</tr></thead><tbody>' +
          nonEmpty.map((r) => '<tr>' + head.map((_, k) => `<td>${inline(r[k] || '')}</td>`).join('') + '</tr>').join('') +
          '</tbody></table></div>'
      );
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) body.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
      out.push(`<blockquote>${renderMarkdown(body.join('\n'), opts)}</blockquote>`);
      continue;
    }
    if (LIST_RE.test(line)) {
      const body = [];
      while (i < lines.length) {
        const l = lines[i];
        if (LIST_RE.test(l) || (l.trim() && indentOf(l) > 0 && !FENCE_RE.test(l))) {
          body.push(l);
          i++;
        } else if (!l.trim()) {
          // A blank line ends the list unless the list carries on after it.
          let j = i + 1;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && (LIST_RE.test(lines[j]) || indentOf(lines[j]) > 0)) i = j;
          else break;
        } else break;
      }
      out.push(renderList(body));
      continue;
    }
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !FENCE_RE.test(lines[i]) &&
      !/^\s{0,3}#{1,6}\s/.test(lines[i]) &&
      !/^\s{0,3}>/.test(lines[i]) &&
      !LIST_RE.test(lines[i]) &&
      !HR_RE.test(lines[i]) &&
      !(/^\s*\|/.test(lines[i]) && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
    ) {
      para.push(inline(lines[i++].trim()));
    }
    out.push(`<p>${para.join('<br>')}</p>`);
  }
  return out.join('\n');
}

module.exports = { renderMarkdown, inline, esc, slug };
