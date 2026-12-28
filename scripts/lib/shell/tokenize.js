'use strict';
/** Splits a shell command into simple commands, words, redirects and here-docs, without running anything. */


/**
 * Splits a shell command into segments (simple commands) with their words,
 * redirects and here-documents. It understands quotes, escapes, ; && || | &
 * and newlines, $( ) and backticks, <( ) and >( ), comments and here-docs.
 * Text inside substitutions is returned in `substs` so it can be checked too.
 */
const MAX_EXPANSION = 256;

/** Unquoted *, ? or [...] make a word a filename pattern: what it runs depends on which files exist. */
function hasUnquotedGlob(text, mask) {
  for (let k = 0; k < text.length; k++) {
    if (mask[k] !== 'u') continue;
    if (text[k] === '*' || text[k] === '?') return true;
    if (text[k] === '[' && text.indexOf(']', k + 1) > k + 1) return true;
  }
  return false;
}

function rangeItems(a, b, step) {
  const out = [];
  const st = Math.max(1, Math.abs(step || 1));
  if (/^-?\d+$/.test(a) && /^-?\d+$/.test(b)) {
    const x = Number(a);
    const y = Number(b);
    for (let v = x; x <= y ? v <= y : v >= y; v += x <= y ? st : -st) {
      out.push(String(v));
      if (out.length > MAX_EXPANSION) break;
    }
    return out;
  }
  const x = a.charCodeAt(0);
  const y = b.charCodeAt(0);
  for (let v = x; x <= y ? v <= y : v >= y; v += x <= y ? st : -st) out.push(String.fromCharCode(v));
  return out;
}

/**
 * Bash brace expansion on one word: pre{a,b}post -> prea post, prebpost;
 * {1..3} -> 1 2 3. Only unquoted braces expand; ${var} is not an expansion.
 * Returns [{ text, mask }]. Empty results are dropped, as bash does.
 */
function expandBraces(text, mask) {
  const done = [];
  const work = [{ text, mask, expanded: false }];
  while (work.length) {
    const cur = work.pop();
    const t = cur.text;
    const m = cur.mask;
    let found = false;
    for (let i = 0; i < t.length && !found; i++) {
      if (t[i] !== '{' || m[i] !== 'u' || (i > 0 && t[i - 1] === '$' && m[i - 1] === 'u')) continue;
      let depth = 0;
      let j = i;
      const commas = [];
      for (; j < t.length; j++) {
        if (m[j] !== 'u') continue;
        if (t[j] === '{') depth++;
        else if (t[j] === '}') {
          depth--;
          if (depth === 0) break;
        } else if (t[j] === ',' && depth === 1) commas.push(j);
      }
      if (j >= t.length) continue;
      const pre = [t.slice(0, i), m.slice(0, i)];
      const post = [t.slice(j + 1), m.slice(j + 1)];
      let alts = null;
      if (commas.length) {
        alts = [];
        let start = i + 1;
        for (const c of [...commas, j]) {
          alts.push([t.slice(start, c), m.slice(start, c)]);
          start = c + 1;
        }
      } else {
        const r = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(?:\.\.(-?\d+))?$/.exec(t.slice(i + 1, j));
        if (r && m.slice(i + 1, j).split('').every((x) => x === 'u')) alts = rangeItems(r[1], r[2], Number(r[3])).map((v) => [v, 'u'.repeat(v.length)]);
      }
      if (!alts) continue;
      found = true;
      for (let k = alts.length - 1; k >= 0; k--) {
        work.push({ text: pre[0] + alts[k][0] + post[0], mask: pre[1] + alts[k][1] + post[1], expanded: true });
      }
    }
    if (!found) {
      if (!(cur.expanded && cur.text === '')) done.push({ text: cur.text, mask: cur.mask });
    }
    if (done.length + work.length > MAX_EXPANSION) {
      return [{ text, mask }]; // too many: keep the word as written (it will look unusual and be treated cautiously)
    }
  }
  return done;
}

function tokenize(src, ps) {
  src = String(src || '');
  const segments = [];
  const ops = new Set();
  const substs = [];
  const heredocQueue = [];
  let seg = newSeg();
  let word = null;
  let mask = ''; // one char per char of `word`: 'u' = unquoted (can be special to the shell), 'q' = quoted
  let pendingRedir = null;
  let pendingFd = null;
  let error = null;
  let i = 0;
  const n = src.length;

  function newSeg() {
    return { words: [], redirects: [], heredocs: [], after: null, globWords: new Set() };
  }
  /** Add text to the current word. Only text outside quotes and escapes is `unquoted`. */
  function add(s, unquoted) {
    word = (word === null ? '' : word) + s;
    mask += (unquoted ? 'u' : 'q').repeat(s.length);
  }
  function flushWord() {
    if (word === null) return;
    // Like bash, expand unquoted {a,b} and {1..3} into separate words (not in PowerShell).
    const expanded = ps ? [{ text: word, mask }] : expandBraces(word, mask);
    if (pendingRedir) {
      if (pendingRedir !== '<<' && pendingRedir !== '<<-' && expanded.length !== 1) error = error || 'a redirect target expands to several files';
      const target = expanded.length ? expanded[0].text : word;
      seg.redirects.push({ op: pendingRedir, target, fd: pendingFd });
      if (pendingRedir === '<<' || pendingRedir === '<<-') {
        heredocQueue.push({ delim: word, strip: pendingRedir === '<<-', seg });
      }
      pendingRedir = null;
      pendingFd = null;
    } else {
      for (const e of expanded) {
        seg.words.push(e.text);
        if (hasUnquotedGlob(e.text, e.mask)) seg.globWords.add(e.text);
      }
    }
    word = null;
    mask = '';
  }
  function endSeg(op) {
    flushWord();
    if (pendingRedir) {
      error = error || 'a redirect has no target';
      pendingRedir = null;
    }
    if (op && !['(', ')', '{', '}'].includes(op)) ops.add(op);
    if (seg.words.length || seg.redirects.length) {
      seg.after = op;
      segments.push(seg);
    }
    seg = newSeg();
  }
  function readBalanced(start) {
    let depth = 1;
    let j = start;
    while (j < n) {
      const ch = src[j];
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === "'") {
        const k = src.indexOf("'", j + 1);
        if (k === -1) return null;
        j = k + 1;
        continue;
      }
      if (ch === '"') {
        let k = j + 1;
        while (k < n && src[k] !== '"') k += src[k] === '\\' ? 2 : 1;
        if (k >= n) return null;
        j = k + 1;
        continue;
      }
      if (ch === '<' && src[j + 1] === '<' && src[j + 2] !== '<') {
        // here-document inside $( ): skip its body so quotes in it don't confuse us
        const m = /^<<-?[ \t]*(['"]?)([A-Za-z_][\w-]*)\1/.exec(src.slice(j));
        if (m) {
          const nl = src.indexOf('\n', j);
          if (nl !== -1) {
            const strip = m[0].startsWith('<<-');
            let k = nl + 1;
            let found = false;
            while (k <= n) {
              let e = src.indexOf('\n', k);
              if (e === -1) e = n;
              const line = src.slice(k, e);
              if ((strip ? line.replace(/^\t+/, '') : line) === m[2]) {
                j = e;
                found = true;
                break;
              }
              k = e + 1;
              if (e === n) break;
            }
            if (found) continue;
          }
        }
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return { inner: src.slice(start, j), end: j + 1 };
      }
      j++;
    }
    return null;
  }
  function findBacktick(start) {
    let j = start;
    while (j < n) {
      if (src[j] === '\\') {
        j += 2;
        continue;
      }
      if (src[j] === '`') return j;
      j++;
    }
    return -1;
  }
  function readHeredocBodies() {
    while (heredocQueue.length) {
      const h = heredocQueue.shift();
      const body = [];
      while (i < n) {
        let j = src.indexOf('\n', i);
        if (j === -1) j = n;
        const line = src.slice(i, j);
        i = j + 1;
        const cmp = h.strip ? line.replace(/^\t+/, '') : line;
        if (cmp === h.delim) break;
        body.push(line);
      }
      h.seg.heredocs.push(body.join('\n'));
    }
  }

  while (i < n) {
    const c = src[i];
    if (!ps && c === '\\') {
      if (src[i + 1] === '\n') {
        i += 2;
        continue;
      }
      add(src[i + 1] || '');
      i += 2;
      continue;
    }
    if (ps && c === '`') {
      add(src[i + 1] || '');
      i += 2;
      continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j === -1) {
        error = error || 'a quote is never closed';
        add(src.slice(i + 1));
        i = n;
        break;
      }
      add(src.slice(i + 1, j));
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let buf = '';
      let closed = false;
      while (j < n) {
        const d = src[j];
        if (d === '"') {
          closed = true;
          break;
        }
        if (!ps && d === '\\' && j + 1 < n && '$`"\\\n'.includes(src[j + 1])) {
          buf += src[j + 1];
          j += 2;
          continue;
        }
        if (ps && d === '`') {
          buf += src[j + 1] || '';
          j += 2;
          continue;
        }
        if (d === '$' && src[j + 1] === '(') {
          const r = readBalanced(j + 2);
          if (!r) {
            error = error || 'a $( is never closed';
            j = n;
            break;
          }
          substs.push(r.inner);
          buf += '$(…)';
          j = r.end;
          continue;
        }
        if (!ps && d === '`') {
          const k = findBacktick(j + 1);
          if (k === -1) {
            error = error || 'a backtick is never closed';
            j = n;
            break;
          }
          substs.push(src.slice(j + 1, k));
          buf += '`…`';
          j = k + 1;
          continue;
        }
        buf += d;
        j++;
      }
      if (!closed) error = error || 'a quote is never closed';
      add(buf);
      i = j + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === '(') {
      const r = readBalanced(i + 2);
      if (!r) {
        error = error || 'a $( is never closed';
        i = n;
        break;
      }
      substs.push(r.inner);
      add('$(…)');
      i = r.end;
      continue;
    }
    if (!ps && c === '`') {
      const k = findBacktick(i + 1);
      if (k === -1) {
        error = error || 'a backtick is never closed';
        i = n;
        break;
      }
      substs.push(src.slice(i + 1, k));
      add('`…`');
      i = k + 1;
      continue;
    }
    if (!ps && (c === '<' || c === '>') && src[i + 1] === '(') {
      const r = readBalanced(i + 2);
      if (!r) {
        error = error || 'a process substitution is never closed';
        i = n;
        break;
      }
      substs.push(r.inner);
      add('<(…)');
      i = r.end;
      continue;
    }
    if (c === '#' && word === null) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '\n') {
      endSeg(';');
      i++;
      readHeredocBodies();
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      flushWord();
      i++;
      continue;
    }
    if (c === ';') {
      endSeg(';');
      i += src[i + 1] === ';' ? 2 : 1;
      continue;
    }
    if (c === '|') {
      if (src[i + 1] === '|') {
        endSeg('||');
        i += 2;
      } else if (src[i + 1] === '&') {
        endSeg('|&');
        i += 2;
      } else {
        endSeg('|');
        i++;
      }
      continue;
    }
    if (c === '&') {
      if (src[i + 1] === '&') {
        endSeg('&&');
        i += 2;
        continue;
      }
      if (src[i + 1] === '>') {
        flushWord();
        const op = src[i + 2] === '>' ? '&>>' : '&>';
        i += op.length;
        pendingRedir = op;
        continue;
      }
      endSeg('&');
      i++;
      continue;
    }
    if (c === '>' || c === '<') {
      let fd = null;
      if (word !== null && /^\d+$/.test(word)) {
        fd = word;
        word = null;
      } else {
        flushWord();
      }
      let op;
      if (c === '>') {
        if (src[i + 1] === '>') op = '>>';
        else if (src[i + 1] === '|') op = '>|';
        else if (src[i + 1] === '&') op = '>&';
        else op = '>';
      } else if (src.startsWith('<<<', i)) op = '<<<';
      else if (src.startsWith('<<-', i)) op = '<<-';
      else if (src[i + 1] === '<') op = '<<';
      else if (src[i + 1] === '&') op = '<&';
      else if (src[i + 1] === '>') op = '<>';
      else op = '<';
      i += op.length;
      if (op === '>&' || op === '<&') {
        const m = /^\s*(\d+|-)(?=$|[\s;|&)])/.exec(src.slice(i));
        if (m) {
          seg.redirects.push({ op, target: '&' + m[1], fd });
          i += m[0].length;
          continue;
        }
        op = op === '>&' ? '&>' : '<';
      }
      pendingRedir = op;
      pendingFd = fd;
      continue;
    }
    if (c === '(' || c === ')') {
      // Like bash, parentheses always end the current word: `(git push)` is `git push`.
      endSeg(c);
      i++;
      continue;
    }
    if ((c === '{' || c === '}') && word === null && (i + 1 >= n || /[\s;]/.test(src[i + 1]))) {
      endSeg(c);
      i++;
      continue;
    }
    add(c, true);
    i++;
  }
  endSeg(null);
  return { segments, ops, substs, error };
}

module.exports = { tokenize };
