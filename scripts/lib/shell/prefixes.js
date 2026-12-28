'use strict';
/** Strips wrappers in front of a command (env, sudo, xargs, timeout, npx, uv run...) to find what really runs. */

const { mergeInto } = require('./result');
const { ASSIGN_RE, SHELL_KEYWORDS, assignName, nameOf, safeAssign } = require('./vocab');

// shell/analyze.js requires this module, so load it lazily to avoid a require cycle.
const analyzeShell = (...args) => require('./analyze').analyzeShell(...args);

function stripPrefixes(words) {
  let w = words.slice();
  let sudo = false;
  let inner = null;
  let envRisk = false;
  const assigned = [];
  const assign = (x) => {
    assigned.push(assignName(x));
    if (!safeAssign(x)) envRisk = true;
  };
  const done = () => ({ words: w, sudo, inner, envRisk, assigned });
  for (let guard = 0; guard < 30 && w.length; guard++) {
    if (SHELL_KEYWORDS.has(w[0])) {
      w.shift();
      continue;
    }
    if (ASSIGN_RE.test(w[0])) {
      assign(w.shift());
      continue;
    }
    const { name } = nameOf(w[0]);
    if (name === 'env') {
      w.shift();
      while (w.length && (w[0].startsWith('-') || ASSIGN_RE.test(w[0]))) {
        const f = w.shift();
        if (ASSIGN_RE.test(f)) assign(f);
        else if (['-u', '--unset', '-C', '--chdir'].includes(f)) w.shift();
        else if (f === '-S' || f === '--split-string') inner = w.splice(0).join(' ');
        else if (/^-S./.test(f)) inner = [f.slice(2), ...w.splice(0)].join(' ');
      }
      if (!w.length && inner === null) w = ['printenv'];
      continue;
    }
    if (name === 'cross-env' || name === 'cross-env-shell') {
      w.shift();
      while (w.length && ASSIGN_RE.test(w[0])) assign(w.shift());
      if (name === 'cross-env-shell') inner = w.splice(0).join(' ');
      continue;
    }
    if (name === 'dotenv' || name === 'env-cmd') {
      envRisk = true; // loads variables from a file
      w.shift();
      const dd = w.indexOf('--');
      if (dd >= 0) w = w.slice(dd + 1);
      else {
        while (w.length && w[0].startsWith('-')) {
          const f = w.shift();
          if (['-e', '-f', '--file', '-c', '-p', '-v', '-r'].includes(f) && w.length) w.shift();
        }
      }
      continue;
    }
    if (name === 'command' && (w[1] === '-v' || w[1] === '-V')) {
      w = ['which', ...w.slice(2)];
      return done();
    }
    if (['command', 'builtin', 'nohup', 'exec', 'stdbuf', 'caffeinate', 'chronic', 'unbuffer', 'noglob', 'time', 'setsid', 'busybox'].includes(name)) {
      w.shift();
      while (w.length && w[0].startsWith('-')) w.shift();
      continue;
    }
    if (name === 'arch') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (f === '-e' && w.length) assign(w.shift());
      }
      continue;
    }
    if (name === 'script') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if ((f === '-c' || f === '--command') && w.length) inner = w.shift();
        else if (['-F', '-t', '-T', '-I', '-O', '-B', '-E', '--log-out', '--log-in', '--log-io', '--log-timing'].includes(f) && w.length) w.shift();
      }
      if (w.length) w.shift(); // transcript file
      if (!w.length && inner === null) w = ['script'];
      if (w[0] === 'script') return done();
      continue;
    }
    if (name === 'watch') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-n', '--interval'].includes(f) && w.length) w.shift();
      }
      if (w.length === 1) inner = w.shift();
      continue;
    }
    if (name === 'flock') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-w', '--timeout', '-E', '--conflict-exit-code'].includes(f) && w.length) w.shift();
      }
      if (w.length) w.shift(); // lock file
      if (w[0] === '-c' || w[0] === '--command') {
        inner = w[1] || '';
        w = [];
      }
      continue;
    }
    if (name === 'nice' || name === 'ionice') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if ((f === '-n' || f === '-c') && w.length) w.shift();
      }
      continue;
    }
    if (name === 'timeout' || name === 'gtimeout') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-s', '-k', '--signal', '--kill-after'].includes(f) && w.length) w.shift();
      }
      if (w.length) w.shift();
      continue;
    }
    if (name === 'sudo' || name === 'doas') {
      sudo = true;
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U'].includes(f) && w.length) w.shift();
      }
      continue;
    }
    if (name === 'xargs') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-I', '-i', '-n', '-P', '-L', '-l', '-d', '-E', '-e', '-s', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--replace'].includes(f) && w.length) w.shift();
      }
      if (!w.length) w = ['echo'];
      continue;
    }
    break;
  }
  return done();
}

function skipRunnerFlags(a) {
  let i = 0;
  while (i < a.length && a[i].startsWith('-')) {
    if (a[i] === '--') {
      i++;
      break;
    }
    if (['-p', '--package', '--with', '--from'].includes(a[i])) i += 2;
    else i++;
  }
  return a.slice(i);
}

/** Turns `npx jest`, `pnpm exec eslint`, `uv run pytest`... into the tool itself. */
function unwrapRunner(name, args, pathy, opts, depth, res) {
  for (let k = 0; k < 5; k++) {
    let rest = null;
    let pkgSpec = false;
    const npxLike = ['npx', 'bunx', 'pnpx'].includes(name) || (name === 'npm' && ['exec', 'x'].includes(args[0]));
    const ci = args.findIndex((a) => a === '-c' || a === '--call');
    if (npxLike && ci >= 0 && args[ci + 1] !== undefined) {
      mergeInto(res, analyzeShell(args[ci + 1], opts, depth + 1));
      return { name, args, pathy };
    }
    if (npxLike || (['pnpm', 'yarn'].includes(name) && args[0] === 'dlx') || (name === 'bun' && args[0] === 'x')) {
      const a = ['npx', 'bunx', 'pnpx'].includes(name) ? args : args.slice(1);
      // A package other than the command's own name could be anything.
      if (a.some((x) => /^(-p|--package)(=|$)/.test(x))) return { name: 'npx-with-package', args, pathy: true };
      rest = skipRunnerFlags(a);
      pkgSpec = true;
    } else if (
      (['pnpm', 'yarn'].includes(name) && args[0] === 'exec') ||
      (['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye'].includes(name) && args[0] === 'run') ||
      (name === 'bundle' && args[0] === 'exec')
    ) {
      rest = skipRunnerFlags(args.slice(1));
    } else if (name === 'sail') {
      if (args[0] === 'test') return { name: 'artisan', args, pathy: false };
      if (['artisan', 'php', 'npm', 'npx', 'yarn', 'pnpm', 'composer', 'node', 'bun', 'pest', 'phpunit', 'pint'].includes(args[0])) rest = args;
    }
    if (!rest || !rest.length) return { name, args, pathy };
    let spec = rest[0];
    if (pkgSpec) {
      // `npx someone/jest`, `npx github:x/y`, `npx @scope/pkg` fetch and run arbitrary code.
      if (/[/:]/.test(spec) || spec.startsWith('@')) return { name: spec.toLowerCase(), args: rest.slice(1), pathy: true };
      spec = spec.replace(/@[^@]*$/, '');
    }
    const nn = nameOf(spec);
    name = nn.name;
    pathy = pkgSpec ? false : nn.pathy;
    args = rest.slice(1);
  }
  return { name, args, pathy };
}

module.exports = {
  stripPrefixes,
  unwrapRunner,
  skipRunnerFlags,
};
