'use strict';
/** Extra checks for commands that are read-only only with some flags (sed, awk, sort, tee...). */

const path = require('path');
const { isPlanDirTarget, isPlanDocTarget, isTmpTarget } = require('../paths');
const { DANGEROUS_ENV_RE, SAFE_ENV_RE, assignName, safeAssign } = require('./vocab');

function sedScriptSafe(script) {
  const cmds = String(script).split(/[;\n]/).map((s) => s.trim()).filter(Boolean);
  if (!cmds.length) return true;
  return cmds.every((c) => {
    const rest = c.replace(/^(\d+|\$|\/(?:[^/\\]|\\.)*\/)(\s*,\s*(\d+|\$|\/(?:[^/\\]|\\.)*\/|\+\d+|~\d+))?\s*!?\s*/, '');
    if (rest === '' || /^[pdqQ=lnNgGhHxz]$/.test(rest)) return true;
    if (rest[0] === 's' && rest.length > 1) {
      const d = rest[1];
      if (/[\w\s\\]/.test(d)) return false;
      const parts = [];
      let cur = '';
      for (let k = 2; k < rest.length; k++) {
        const ch = rest[k];
        if (ch === '\\' && k + 1 < rest.length) {
          cur += ch + rest[k + 1];
          k++;
          continue;
        }
        if (ch === d) {
          parts.push(cur);
          cur = '';
          continue;
        }
        cur += ch;
      }
      parts.push(cur);
      return parts.length === 3 && /^[gIip0-9mM]*$/.test(parts[2]);
    }
    return false;
  });
}

function sedReadOnly(args) {
  const scripts = [];
  let haveE = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--in-place' || a.startsWith('--in-place=')) return false;
    if (/^-[^-]/.test(a) && /^-[a-zA-Z]*[iI]/.test(a)) return false; // -i (GNU) and -I (BSD) edit in place
    if (a === '-f' || a === '--file' || a.startsWith('--file=') || /^-[a-zA-Z]*f$/.test(a)) return false;
    if (a === '-e' || a === '--expression') {
      scripts.push(args[++i] || '');
      haveE = true;
      continue;
    }
    if (a.startsWith('--expression=')) {
      scripts.push(a.slice(13));
      haveE = true;
      continue;
    }
    if (a.startsWith('-')) continue;
    if (!haveE && scripts.length === 0) scripts.push(a);
  }
  return scripts.every(sedScriptSafe);
}

function awkReadOnly(args) {
  let prog = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-f' || a.startsWith('--file') || a === '-i' || a.startsWith('--include') || a === '-E' || a === '--exec' || /^-l/.test(a) || a === '--load') return false;
    if (['-v', '-F', '--assign', '--field-separator'].includes(a)) {
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    prog = a;
    break;
  }
  if (prog === null) return false;
  return !/system\s*\(|\|\s*"|\|&|getline|>\s*"|>>|\bprintf?\b[^;}]*>|close\s*\(|fflush|ENVIRON\s*\[/.test(prog);
}

function readGuard(name, args, opts) {
  const nonflags = args.filter((a) => !a.startsWith('-'));
  const ctx = opts && opts.ctx;
  // After a `cd`, relative paths are relative to the new folder (or unknown).
  const known = !(opts && opts.cwdMoved && !opts.cwd);
  const at = (f) => (opts && opts.cwdMoved && opts.cwd ? path.resolve(opts.cwd, f) : f);
  switch (name) {
    case 'sed':
      return sedReadOnly(args);
    case 'sort':
      return !args.some((a) => a === '-o' || (/^-[a-zA-Z]*o/.test(a) && !a.startsWith('--')) || a.startsWith('--output') || a.startsWith('--compress-program'));
    case 'uniq':
      return args.filter((a) => !a.startsWith('-') || a === '-').length <= 1;
    case 'xxd':
      return !args.some((a) => a === '-r' || a === '-revert') && nonflags.length <= 1;
    case 'rg':
      return !args.some((a) => a === '--pre' || a.startsWith('--pre=') || a.startsWith('--hostname-bin'));
    case 'ag':
    case 'ack':
    case 'bat':
      return !args.some((a) => a.startsWith('--pager'));
    case 'less':
    case 'more':
      return !args.some((a) => /^-[a-zA-Z]*[oO]/.test(a) || /^--(log-file|LOG-FILE|lesskey)/.test(a) || a.startsWith('+'));
    case 'history':
      return args.every((a) => /^\d+$/.test(a));
    case 'hash':
      return !args.some((a) => /^-[a-zA-Z]*p/.test(a));
    case 'fd':
    case 'fdfind':
      return !args.some((a) => ['-x', '--exec', '-X', '--exec-batch'].includes(a));
    case 'yq':
      return !args.some((a) => a === '--inplace' || a === '-s' || a.startsWith('--split-exp') || (/^-[a-zA-Z]*i/.test(a) && !a.startsWith('--')));
    case 'tree':
      return !args.includes('-o');
    case 'date':
      return !args.some((a) => a === '-s' || a.startsWith('--set'));
    case 'hostname':
      return nonflags.length === 0;
    case 'file':
      return !args.some((a) => /^-[a-zA-Z]*C/.test(a) || a === '--compile');
    case 'man':
      return !args.some((a) => /^(-P|--pager|-H|--html|-t|-T)/.test(a));
    case 'base64':
      return !args.some((a) => /^(-o|--output)(=|$)/.test(a) || /^-[a-zA-Z]*o$/.test(a));
    case 'awk':
    case 'gawk':
    case 'mawk':
    case 'nawk':
      return awkReadOnly(args);
    case 'export':
      return args.every((a) => !a.startsWith('-') && (a.includes('=') ? safeAssign(a) : SAFE_ENV_RE.test(a)));
    case 'declare':
    case 'typeset':
    case 'local':
      return !args.some((a) => /^-[a-zA-Z]*x/.test(a)) && args.every((a) => !a.includes('=') || !DANGEROUS_ENV_RE.test(assignName(a)));
    case 'source':
    case '.':
      return args.length >= 1 && /^(\.\/)?(\.?venv|env|virtualenv)\/bin\/activate(\.(fish|csh))?$/.test(args[0]);
    case 'tee':
      return !!ctx && known && nonflags.every((f) => !/\$|`|…|[*?]/.test(f) && (isPlanDocTarget(ctx, at(f)) || isTmpTarget(ctx, at(f))));
    case 'mkdir':
      return !!ctx && known && nonflags.length > 0 && nonflags.every((f) => isPlanDirTarget(ctx, at(f)));
    case 'find':
      return !args.some((a) => ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'].includes(a));
    default:
      return true;
  }
}

module.exports = {
  readGuard,
  sedReadOnly,
  sedScriptSafe,
  awkReadOnly,
};
