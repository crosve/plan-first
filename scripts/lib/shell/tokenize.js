'use strict';
/** Splits a shell command into simple commands, words, redirects and here-docs, without running anything. */


/**
 * Splits a shell command into segments (simple commands) with their words,
 * redirects and here-documents. It understands quotes, escapes, ; && || | &
 * and newlines, $( ) and backticks, <( ) and >( ), comments and here-docs.
 * Text inside substitutions is returned in `substs` so it can be checked too.
 */
function tokenize(src, ps) {
  src = String(src || '');
  const segments = [];
  const ops = new Set();
  const substs = [];
  const heredocQueue = [];
  let seg = newSeg();
  let word = null;
  let pendingRedir = null;
  let pendingFd = null;
  let error = null;
  let i = 0;
  const n = src.length;

  function newSeg() {
    return { words: [], redirects: [], heredocs: [], after: null };
  }
  function add(s) {
    word = (word === null ? '' : word) + s;
  }
  function flushWord() {
    if (word === null) return;
    if (pendingRedir) {
      seg.redirects.push({ op: pendingRedir, target: word, fd: pendingFd });
      if (pendingRedir === '<<' || pendingRedir === '<<-') {
        heredocQueue.push({ delim: word, strip: pendingRedir === '<<-', seg });
      }
      pendingRedir = null;
      pendingFd = null;
    } else {
      seg.words.push(word);
    }
    word = null;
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
    add(c);
    i++;
  }
  endSeg(null);
  return { segments, ops, substs, error };
}

module.exports = { tokenize };
