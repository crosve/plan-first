'use strict';
/** The shell analyser: classifies every part of a command, including nested $( ), bash -c, eval, package scripts and git aliases. */

const { classifyClaudeCli, classifyGh, curlLocalRead, hasWriteMethod } = require('./cli');
const { classifyGit } = require('./git');
const { containerInner, dbResetReason, infraLike, infraReadLike } = require('./infra');
const { classifyPs } = require('./powershell');
const { stripPrefixes, unwrapRunner } = require('./prefixes');
const { readGuard } = require('./readonly');
const { absorb, fileWrites, mergeInto, worstCat } = require('./result');
const { destructiveSql, scanSqlFiles, sqlFilesFromWords } = require('./sql');
const { PM_BUILTINS, auditOrInfoLike, hasFixFlag, packageScriptName, testLike } = require('./tests');
const { tokenize } = require('./tokenize');
const { ARTIFACT_RE, CAT_RANK, DANGEROUS_ENV_RE, DB_CLIENTS, DOWNLOADERS, OUTPUT_REDIRS, PS_SHELLS, READ_CMDS, SHELLS, SINKS, isLongPrefix, nameOf } = require('./vocab');
const { isInside, uniq } = require('../util');
const path = require('path');

/** Commands that change the shell's folder for the rest of the command. */
const CD_CMDS = new Set(['cd', 'pushd', 'popd', 'chdir', 'set-location', 'sl', 'push-location', 'pop-location']);
/** Tools whose first arguments decide what they do: a wildcard there could turn into anything. */
const SUBCOMMAND_TOOLS = new Set(['git', 'gh', 'glab', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'cargo', 'docker', 'podman', 'kubectl', 'helm', 'terraform', 'tofu', 'pulumi', 'vercel', 'netlify', 'fly', 'flyctl', 'heroku', 'firebase', 'wrangler', 'supabase', 'aws', 'gcloud', 'az', 'gsutil', 'cdk', 'sam', 'eas', 'vsce', 'dart', 'flutter', 'gem', 'twine', 'poetry', 'uv', 'deno', 'pod', 'railway', 'claude', 'python', 'python3', 'php', 'rails', 'rake', 'prisma', 'make']);

/**
 * Record which module (and which rule) classified a command. This is what
 * `gate.js explain` and failing tests print, so a wrong decision points at the
 * file that made it.
 */
function by(module, info, rule) {
  if (!info.by) info.by = module;
  if (rule && !info.rule) info.rule = rule;
  return info;
}

const VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '-R', '--repo', '--hostname', '--prefix', '-w', '--workspace', '--filter', '-p', '--project', '--profile', '--region', '--context', '-n', '--namespace']);

/** The word in subcommand position (`push` in `git -C dir push`). */
function subcommandWord(args) {
  for (let i = 0; i < args.length; i++) {
    if (VALUE_FLAGS.has(args[i])) {
      i++;
      continue;
    }
    if (!args[i].startsWith('-')) return args[i];
  }
  return null;
}

/** Classify one simple command (already split into words). */
function classifyWords(words, opts, depth, res) {
  const pre = stripPrefixes(words);
  let innerCat = 'read';
  if (pre.inner !== null && pre.inner !== undefined) {
    const sub = analyzeShell(pre.inner, opts, depth + 1);
    mergeInto(res, sub);
    innerCat = worstCat(sub);
  }
  const w = pre.words;
  if (!w.length) {
    // Only assignments: harmless, unless they change what later commands run.
    const risky = pre.assigned.some((n) => DANGEROUS_ENV_RE.test(n));
    return by('shell/vocab.js', { cat: risky ? 'build' : innerCat, name: '' }, risky ? 'sets a variable that changes what later commands run' : 'only sets variables');
  }
  if (/\$|`|…/.test(w[0])) return by('shell/analyze.js', { cat: 'build', name: w[0], dynamic: true }, 'command name comes from a variable or $( )');
  const globs = opts.globWords;
  if (globs && globs.has(w[0])) return by('shell/analyze.js', { cat: 'build', name: w[0], dynamic: true }, 'command name is a wildcard pattern');
  if (globs && SUBCOMMAND_TOOLS.has(nameOf(w[0]).name) && globs.has(subcommandWord(w.slice(1)))) {
    return by('shell/analyze.js', { cat: 'build', name: nameOf(w[0]).name, dynamic: true }, 'a wildcard where the subcommand goes');
  }
  const first = nameOf(w[0]);
  const un = unwrapRunner(first.name, w.slice(1), first.pathy, opts, depth, res);
  const info = classifyCore(un.name, un.args, opts, depth, res);
  info.name = un.name;
  info.notes = info.notes || [];
  if (un.name !== first.name) info.notes.push(`shell/prefixes.js: runs \`${un.name}\` via \`${first.name}\``);
  if (un.pathy && info.cat === 'read') {
    info.cat = 'build';
    info.notes.push('shell/vocab.js: a project file with the same name as a read-only command is not trusted');
  }
  if (pre.envRisk && (info.cat === 'read' || info.cat === 'test')) {
    info.cat = 'build';
    info.notes.push('shell/prefixes.js: an environment variable in front of it could change what runs');
  }
  if (opts.cwdMoved && (info.cat === 'test' || (info.cat === 'read' && ['source', '.'].includes(un.name)))) {
    const inside = opts.cwd && opts.ctx && isInside(opts.cwd, opts.ctx.projectDir);
    if (!inside) {
      info.cat = 'build';
      info.notes.push("shell/analyze.js: runs after `cd` out of the project, where its config and scripts could be anything");
    }
  }
  if (CAT_RANK[innerCat] > CAT_RANK[info.cat]) info.cat = innerCat;
  if (SINKS.has(un.name)) info.sink = true;
  return info;
}

function classifyCore(name, args, opts, depth, res) {
  const ps = !!opts.ps;
  if (SHELLS.has(name)) {
    const ci = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    if (ci >= 0 && ci + 1 < args.length) {
      const sub = analyzeShell(args[ci + 1], { ...opts, ps: false }, depth + 1);
      mergeInto(res, sub);
      return by('shell/analyze.js', { cat: worstCat(sub) }, `${name} -c: judged by the command inside`);
    }
    return by('shell/analyze.js', { cat: 'build' }, 'runs a shell script');
  }
  if (PS_SHELLS.has(name)) {
    const ci = args.findIndex((a) => /^-(c|command|e|ec|enc|encodedcommand)$/i.test(a));
    if (ci >= 0 && /^-(e|ec|enc|encodedcommand)$/i.test(args[ci])) return by('shell/analyze.js', { cat: 'build', dynamic: true }, 'encoded PowerShell command');
    if (ci >= 0) {
      const sub = analyzeShell(args.slice(ci + 1).join(' '), { ...opts, ps: true }, depth + 1);
      mergeInto(res, sub);
      return by('shell/analyze.js', { cat: worstCat(sub) }, `${name} -Command: judged by the command inside`);
    }
    return by('shell/analyze.js', { cat: 'build' }, 'runs a PowerShell script');
  }
  if (name === 'cmd' && args.some((a) => /^\/[ck]$/i.test(a))) {
    const k = args.findIndex((a) => /^\/[ck]$/i.test(a));
    const sub = analyzeShell(args.slice(k + 1).join(' '), { ...opts, ps: true }, depth + 1);
    mergeInto(res, sub);
    return by('shell/analyze.js', { cat: CAT_RANK[worstCat(sub)] < CAT_RANK.build ? 'build' : worstCat(sub) }, 'cmd /c: judged by the command inside');
  }
  if (name === 'eval' || (ps && (name === 'invoke-expression' || name === 'iex'))) {
    if (!args.length) return by('shell/analyze.js', { cat: 'build' }, 'eval');
    const sub = analyzeShell(args.join(' '), opts, depth + 1);
    mergeInto(res, sub);
    return by('shell/analyze.js', { cat: worstCat(sub) }, 'eval: judged by the command inside');
  }
  if (ps && ['start-process', 'saps', 'start'].includes(name)) {
    let file = null;
    let argl = '';
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (/^-(filepath|fi|f)$/i.test(a)) {
        file = args[++i];
        continue;
      }
      if (/^-(argumentlist|args|a)$/i.test(a)) {
        argl = args[++i] || '';
        continue;
      }
      if (a.startsWith('-')) {
        if (/^-(verb|workingdirectory|wo|redirectstandard\w*|windowstyle|credential)$/i.test(a)) i++;
        continue;
      }
      if (file === null) file = a;
      else if (!argl) argl = a;
    }
    if (!file) return by('shell/analyze.js', { cat: 'build' }, 'Start-Process');
    const sub = analyzeShell(`${file} ${argl.replace(/,/g, ' ')}`, opts, depth + 1);
    mergeInto(res, sub);
    return by('shell/analyze.js', { cat: CAT_RANK[worstCat(sub)] < CAT_RANK.build ? 'build' : worstCat(sub) }, 'Start-Process: judged by the program it starts');
  }
  if (name === 'osascript' && args.length) {
    return by('shell/analyze.js', { cat: 'build', blockedWhy: "plan-first: osascript (AppleScript) can run any command, so plan-first can't check it and blocks it. Run the command directly instead." }, 'osascript is always blocked');
  }
  if (name === 'alias') {
    for (const a of args) {
      const eq = a.indexOf('=');
      if (eq > 0) mergeInto(res, analyzeShell(a.slice(eq + 1), opts, depth + 1));
    }
    return by('shell/analyze.js', { cat: 'read' }, 'alias: the aliased command is checked too');
  }
  if (ps) {
    const p = classifyPs(name, args);
    if (p) return by('shell/powershell.js', p, name);
  }
  if (name === 'git') return by('shell/git.js', classifyGit(args, opts, depth, res));
  if (name === 'gh') return by('shell/cli.js', classifyGh(args), 'gh');
  if (name === 'claude') return by('shell/cli.js', classifyClaudeCli(args), 'claude CLI');

  const inner = containerInner(name, args);
  if (inner) {
    if (inner.length) {
      const ii = classifyWords(inner, opts, depth + 1, res);
      absorb(res, ii);
      if (ii.db) {
        const why = destructiveSql(inner.join(' '));
        if (why) res.risky.push(why);
      }
    }
    return by('shell/infra.js', { cat: 'build' }, 'command run inside a container: checked too');
  }

  const reset = dbResetReason(name, args);
  if (reset) return by('shell/infra.js', { cat: 'build', risky: reset }, 'database reset');
  if (infraReadLike(name, args)) return by('shell/infra.js', { cat: 'read' }, 'read-only cloud/container query');
  const infra = infraLike(name, args);
  if (infra) return by('shell/infra.js', { cat: infra.push ? 'push' : 'build', push: !!infra.push, risky: infra.risky || null }, infra.push ? 'deploy / publish' : 'infrastructure');

  // Package scripts: look inside `npm run x` / `yarn x` and judge them by what they run.
  const script = packageScriptName(name, args);
  if (script && opts.pkgScripts && !(opts.cwdMoved && !opts.cwd)) {
    const scripts = opts.pkgScripts(opts.cwd) || {};
    const bodies = [scripts[`pre${script}`], scripts[script], scripts[`post${script}`]].filter((x) => typeof x === 'string');
    if (bodies.length) {
      const si = analyzeShell(bodies.join('\n'), { ...opts, ps: false, inScript: true }, depth + 1);
      res.risky.push(...si.risky);
      if (si.push) res.push = true;
      if (si.protectedHit) res.protectedHit = true;
      res.blocked.push(...si.blocked);
      const worst = worstCat(si);
      const testy = (worst === 'read' || worst === 'test') && !si.dynamic && !si.parseError && !fileWrites(si).length;
      // `children` is for explanations only; the script's parts don't count as parts of this command.
      return by('shell/analyze.js', { cat: testy && !hasFixFlag(args) && !args.includes('-u') ? 'test' : 'build', children: si.segments.concat(si.nested) }, `package.json script "${script}": judged by what it runs`);
    }
  }

  if (['rm', 'unlink', 'trash', 'shred', 'rimraf'].includes(name) || (name === 'shx' && args[0] === 'rm')) {
    if (name === 'shred') return by('shell/analyze.js', { cat: 'build', risky: 'shred destroys file contents for good' }, 'shred');
    const a2 = name === 'shx' ? args.slice(1) : args;
    const recursive = name === 'rimraf' || a2.some((a) => isLongPrefix(a, '--recursive') || (/^-[^-]/.test(a) && /[rR]/.test(a)));
    if (recursive) {
      const targets = a2.filter((a) => !a.startsWith('-'));
      // Deleting build output (dist, coverage...) is routine and can be regenerated.
      if (targets.length && targets.every((t) => ARTIFACT_RE.test(t))) return by('shell/analyze.js', { cat: opts.inScript ? 'test' : 'build' }, 'deletes build output only (not destructive)');
      return by('shell/analyze.js', { cat: 'build', risky: 'rm -r permanently deletes folders and everything in them' }, 'recursive delete');
    }
    return by('shell/analyze.js', { cat: 'build' }, 'deletes files');
  }
  if (name === 'find') {
    if (args.includes('-delete')) return by('shell/analyze.js', { cat: 'build', risky: 'find -delete permanently deletes every file it matches' }, 'find -delete');
    const ei = args.findIndex((a) => ['-exec', '-execdir', '-ok', '-okdir'].includes(a));
    if (ei >= 0) {
      let end = args.findIndex((a, k) => k > ei && (a === ';' || a === '+'));
      if (end < 0) end = args.length;
      const innerInfo = classifyWords(args.slice(ei + 1, end), opts, depth + 1, res);
      absorb(res, innerInfo);
      if (innerInfo.risky) return by('shell/analyze.js', { cat: 'build' }, 'find -exec: the command it runs is destructive');
      if (['rm', 'unlink', 'shred', 'remove-item', 'rimraf'].includes(innerInfo.name)) return by('shell/analyze.js', { cat: 'build', risky: 'find -exec rm deletes every file it matches' }, 'find -exec rm');
      return by('shell/readonly.js', { cat: innerInfo.cat === 'read' && readGuard('find', args.slice(0, ei).concat(args.slice(end + 1)), opts) ? 'read' : 'build' }, 'find -exec: judged by the command it runs');
    }
    return by('shell/readonly.js', { cat: readGuard('find', args, opts) ? 'read' : 'build' }, 'find');
  }
  if (name === 'dd' && args.some((a) => a.startsWith('of='))) return by('shell/analyze.js', { cat: 'build', risky: 'dd overwrites raw disk or file data' }, 'dd of=');
  if (/^mkfs/.test(name) || ['wipefs', 'fdisk', 'sfdisk', 'parted'].includes(name)) return by('shell/analyze.js', { cat: 'build', risky: `${name} erases a disk` }, 'disk tool');
  if (name === 'diskutil' && args.some((a) => /^(erase|partition|zero|secureErase|reformat)/i.test(a))) return by('shell/analyze.js', { cat: 'build', risky: 'diskutil erase wipes a disk' }, 'diskutil erase');
  if (DOWNLOADERS.has(name)) {
    const toCodeHost = /(github\.com|gitlab\.com|bitbucket\.org)/i.test(args.join(' '));
    const unknownHost = args.some((a) => /\$|`|…/.test(a));
    const write = hasWriteMethod(name, args);
    if (write && (toCodeHost || unknownHost)) return by('shell/cli.js', { cat: 'push', push: true, downloader: true }, 'HTTP write to a code host (or an unknown host)');
    if (!write && curlLocalRead(name, args)) return by('shell/cli.js', { cat: 'read' }, 'GET to localhost');
    return by('shell/cli.js', { cat: 'build', downloader: true }, 'network download or upload');
  }
  if (DB_CLIENTS.has(name) || (name === 'wrangler' && args.includes('execute')) || (name === 'prisma' && args.includes('execute'))) {
    return by('shell/sql.js', { cat: 'build', db: true }, 'database client: its SQL is checked');
  }
  if (auditOrInfoLike(name, args)) return by('shell/tests.js', { cat: 'read' }, 'audit or package information');
  if (testLike(name, args)) return by('shell/tests.js', { cat: 'test' }, 'known test or lint command');
  // `yarn <bin>` / `pnpm <bin>` run a project tool: check the tool itself.
  if (['yarn', 'pnpm'].includes(name) && args[0] && !args[0].startsWith('-') && !PM_BUILTINS.has(args[0])) {
    const innerInfo = classifyWords(args, opts, depth + 1, res);
    return by('shell/analyze.js', { ...innerInfo, cat: innerInfo.cat === 'read' ? 'build' : innerInfo.cat }, `${name} runs the project tool \`${args[0]}\``);
  }
  if (READ_CMDS.has(name)) {
    const ok = readGuard(name, args, opts);
    return ok ? by('shell/vocab.js', { cat: 'read' }, 'known read-only command') : by('shell/readonly.js', { cat: 'build' }, 'a flag makes this command write or run something');
  }
  return by('shell/vocab.js', { cat: 'build' }, 'not a known read-only or test command');
}

/**
 * Analyse a whole shell command. Returns its segments with a category each
 * (read, test, git-local, build, push), plus everything risky, outward or
 * protected that was found anywhere in it, including inside $( ), bash -c,
 * eval, package scripts, containers and git aliases.
 */
function analyzeShell(cmd, opts, depth) {
  opts = opts || {};
  depth = depth || 0;
  const res = { segments: [], nested: [], risky: [], push: false, subst: false, parseError: null, writeTargets: [], protectedHit: false, ops: new Set(), dynamic: false, dynamicWrite: false, blocked: [], notes: [] };
  const note = (module, text) => res.notes.push(`${module}: ${text}`);
  if (depth > 6) {
    res.parseError = 'the command is nested too deeply to check';
    return res;
  }
  const t = tokenize(cmd, !!opts.ps);
  if (t.error) {
    res.parseError = t.error;
    note('shell/tokenize.js', t.error);
  }
  t.ops.forEach((o) => res.ops.add(o));
  if (t.substs.length) res.subst = true;

  // Follow `cd` so relative paths, package scripts and test configs are judged in the right folder.
  const baseCwd = opts.cwd || process.cwd();
  let vcwd = baseCwd;
  const infos = t.segments.map((seg) => {
    const o = { ...opts, globWords: seg.globWords };
    if (vcwd !== baseCwd) {
      o.cwd = vcwd;
      o.cwdMoved = true;
    }
    const sw = stripPrefixes(seg.words).words;
    const cdName = sw.length ? nameOf(sw[0]).name : '';
    if (CD_CMDS.has(cdName)) {
      const target = sw.slice(1).find((a) => !a.startsWith('-'));
      if (['popd', 'pop-location'].includes(cdName) || !target || target === '-' || /^~|\$|`|…|[*?[]/.test(target) || vcwd === null) vcwd = null;
      else vcwd = path.resolve(vcwd, target);
    }
    const info = classifyWords(seg.words, o, depth, res);
    info.seg = seg;
    info.depth = depth;
    absorb(res, info);
    for (const r of seg.redirects) {
      if (OUTPUT_REDIRS.has(r.op) || r.op === '<>') {
        const tgt = String(r.target);
        if (tgt.startsWith('&')) continue;
        if (/\$|`|…|[*?]/.test(tgt) || (o.cwdMoved && !o.cwd && !path.isAbsolute(tgt))) {
          res.dynamicWrite = true;
          note('shell/analyze.js', `writes to a path plan-first can't pin down (${tgt})`);
        }
        res.writeTargets.push(o.cwdMoved && o.cwd && !path.isAbsolute(tgt) ? path.resolve(o.cwd, tgt) : tgt);
      }
    }
    return info;
  });
  res.segments = infos;

  // Pipelines: a download piped into a shell, SQL piped into a database client.
  const groups = [];
  let group = [];
  t.segments.forEach((seg, k) => {
    group.push(infos[k]);
    if (seg.after !== '|' && seg.after !== '|&') {
      groups.push(group);
      group = [];
    }
  });
  if (group.length) groups.push(group);
  for (const g of groups) {
    const dl = g.findIndex((x) => x.downloader);
    if (dl >= 0 && g.slice(dl + 1).some((x) => x.sink)) {
      res.risky.push('piping a download straight into a shell runs code from the internet');
      note('shell/analyze.js', 'a download is piped into a shell');
    }
    if (g.some((x) => x.db)) {
      const text = g.map((x) => x.seg.words.join(' ') + '\n' + x.seg.heredocs.join('\n') + '\n' + x.seg.redirects.filter((r) => r.op === '<<<').map((r) => r.target).join('\n')).join('\n');
      const why = destructiveSql(text);
      if (why) {
        res.risky.push(why);
        note('shell/sql.js', why);
      }
      const files = [];
      for (const x of g) {
        if (['cat', 'type', 'get-content', 'gc', 'head', 'tail', 'less'].includes(x.name)) files.push(...x.seg.words.slice(1).filter((a) => !a.startsWith('-')));
        files.push(...x.seg.redirects.filter((r) => r.op === '<').map((r) => r.target));
        if (x.db) files.push(...sqlFilesFromWords(x.seg.words));
      }
      scanSqlFiles(files, opts, res);
    }
  }
  if (infos.some((x) => x.downloader) && infos.some((x) => ['iex', 'invoke-expression'].includes(x.name))) {
    res.risky.push('running a downloaded script runs code from the internet');
    note('shell/analyze.js', 'a download is passed to Invoke-Expression');
  }
  // A download saved to a file and then run in the same command.
  const downloaded = new Set();
  const normF = (f) => String(f).replace(/^\.[\\/]/, '');
  for (const x of infos) {
    if (!x.downloader) continue;
    const w = x.seg.words;
    w.forEach((a, k) => {
      const isOut = ['-o', '--output', '-O', '--output-document'].includes(a) || a.toLowerCase() === '-outfile';
      if (isOut && w[k + 1]) downloaded.add(normF(w[k + 1]));
      const m = /^--(output|output-document)=(.+)$/.exec(a);
      if (m) downloaded.add(normF(m[2]));
    });
    x.seg.redirects.forEach((r) => OUTPUT_REDIRS.has(r.op) && downloaded.add(normF(r.target)));
  }
  if (downloaded.size) {
    for (const x of infos) {
      if (x.downloader) continue;
      if (x.seg.words.some((wd, k) => downloaded.has(normF(wd)) && (k === 0 || x.sink))) {
        res.risky.push('running a script straight after downloading it runs code from the internet');
        note('shell/analyze.js', 'a downloaded file is run in the same command');
      }
    }
  }
  // Substitutions: check what runs inside them too.
  for (const inner of t.substs) {
    const sub = analyzeShell(inner, opts, depth + 1);
    mergeInto(res, sub);
    if (sub.segments.some((x) => x.downloader) && infos.some((x) => x.sink)) {
      res.risky.push('running a downloaded script runs code from the internet');
    }
  }
  res.risky = uniq(res.risky);
  return res;
}

module.exports = { analyzeShell };
