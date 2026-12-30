'use strict';
/** PreToolUse: decides whether an edit, command or MCP call may go ahead. */

const fs = require('fs');
const path = require('path');
const { AGENT_TOOLS, FILE_TOOLS, PLAN_DOC_RE, QUICK_FIX_MAX_FILES, READ_TOOLS, SHELL_TOOLS } = require('../constants');
const { classifyMcp, collectStrings } = require('../mcp');
const { AGENT_MSG, PROTECTED_MSG, PROTECTED_READ_MSG, deny, envMsg, lockedMsg, pageMsg, pushMsg, requireGrants, riskyMsg, secretMsg } = require('../messages');
const { isEnvFile, isPlanDocTarget, isProtectedPath, isTmpTarget, mentionsDataDir, mentionsSettings, quickFixBlockedReason, relInProject } = require('../paths');
const { currentApproval, sidecar } = require('../plans');
const { isPlanPagePath, refreshPlanPages } = require('../plan-view');
const { gitIgnored, gitLines } = require('../repo');
const { findSecret } = require('../secrets');
const { modeLine, shellLines } = require('../explain');
const { shellOpts } = require('../shell/options');
const { fileWrites } = require('../shell/result');
const { PURE_VIEW, isLongPrefix } = require('../shell/vocab');
const { loadState, pushOk, quickFixOk, riskyOk, saveState } = require('../state');
const { isInside, realish, uniq } = require('../util');

// shell/analyze.js requires this module, so load it lazily to avoid a require cycle.
const analyzeShell = (...args) => require('../shell/analyze').analyzeShell(...args);

function isPlanFirstAgent(agentType) {
  return /(repo-explorer|senior-swe|security-reviewer)$/.test(String(agentType || ''));
}

function checkFileTool(ctx, state, mode, active, ti) {
  const raw = ti.file_path || ti.notebook_path || ti.path || '';
  if (!raw) return deny("plan-first: this edit has no file path, so it can't be checked.", 'events/pre-tool.js (no file path)');
  const abs = realish(path.isAbsolute(raw) ? raw : path.join(ctx.projectDir, raw));
  const rel = relInProject(ctx, abs);
  const content = [ti.content, ti.new_string, ti.new_source, ...(Array.isArray(ti.edits) ? ti.edits.map((e) => e && e.new_string) : [])]
    .filter((x) => typeof x === 'string')
    .join('\n');

  if (ctx.trace) ctx.trace.push(`file: ${rel || abs}${rel && PLAN_DOC_RE.test(rel) ? ' (a plan or notes file)' : ''}`);
  if (isProtectedPath(ctx, abs)) return deny(PROTECTED_MSG, 'paths.js (protected: lock state, plugin or Claude settings)');
  if (mode.agent) return deny(AGENT_MSG, 'events/pre-tool.js (review agents are read-only)');
  if (isPlanPagePath(ctx, abs)) return deny(pageMsg(rel), 'plan-view.js (plan pages are made by plan-first)');
  const secret = findSecret(content);
  if (secret && !(isEnvFile(abs) && gitIgnored(ctx, abs))) return deny(secretMsg(secret, rel || abs), `secrets.js (${secret})`);

  if (rel && PLAN_DOC_RE.test(rel)) {
    if (active && rel === active.plan) {
      return {
        context:
          'plan-first: you are editing the approved plan. Any change to it cancels the approval and locks code again; ' +
          'the user will have to type `approve plan` after a new senior review. Track progress in the ' +
          `${sidecar(active.plan, 'notes')} file instead.`,
      };
    }
    return {};
  }
  if (!rel) {
    if (ctx.tmpDirs.some((d) => isInside(abs, d))) {
      return mode.building ? {} : deny(lockedMsg(ctx, state, `Writing ${abs} needs an approved plan (while locked, only docs/plans/ can be written).`), 'events/pre-tool.js (lock: temp files need a plan)');
    }
    return deny(`plan-first: ${abs} is outside this project. plan-first only lets Claude change files inside the project (and temporary folders).`, 'paths.js (outside the project)');
  }
  if (mode.building) return {};
  if (mode.quick) {
    if (!fs.existsSync(abs)) return deny('plan-first: `quick fix` only covers files that already exist. Creating a new file needs a plan.', 'events/pre-tool.js (quick fix: existing files only)');
    const why = quickFixBlockedReason(rel);
    if (why) return deny(`plan-first: \`quick fix\` can't touch ${why} (${rel}). That needs a plan the user approves.`, `paths.js (quick fix can't touch ${why})`);
    const files = new Set(state.quickFix.files || []);
    if (!files.has(rel) && files.size >= QUICK_FIX_MAX_FILES) {
      return deny(`plan-first: \`quick fix\` allows up to ${QUICK_FIX_MAX_FILES} files and has already used ${[...files].join(', ')}. A bigger change needs a plan.`, `events/pre-tool.js (quick fix: ${QUICK_FIX_MAX_FILES} files at most)`);
    }
    files.add(rel);
    state.quickFix.files = [...files];
    state._dirty = true;
    return {};
  }
  return deny(lockedMsg(ctx, state, `Changing ${rel} needs an approved plan.`), 'events/pre-tool.js (lock: code changes need an approved plan)');
}

function checkEnvCommit(ctx, segs) {
  for (const s of segs) {
    const args = s.gitArgs || [];
    const specs = args.filter((a) => !a.startsWith('-'));
    if (s.gitSub === 'add') {
      const force = args.some((a) => isLongPrefix(a, '--force') || (/^-[^-]/.test(a) && a.includes('f')));
      const broad =
        args.some((a) => ['--all', '--update', '--no-ignore-removal'].includes(a) || isLongPrefix(a, '--all') || a.startsWith('--pathspec-from-file') || (/^-[^-]/.test(a) && /[Au]/.test(a))) ||
        specs.some((sp) => sp.startsWith(':') || /[*?[]/.test(sp));
      let cands = gitLines(ctx, ['ls-files', '--others', '--exclude-standard']).concat(gitLines(ctx, ['ls-files', '--modified'])).filter(isEnvFile);
      if (force) cands = cands.concat(specs.map(normSpec).filter(isEnvFile));
      for (const f of uniq(cands)) {
        if (broad || specs.some((sp) => pathspecCovers(sp, f))) return envMsg(f);
      }
    }
    if (s.gitSub === 'update-index' && specs.map(normSpec).some(isEnvFile)) return envMsg(specs.map(normSpec).find(isEnvFile));
    if (s.gitSub === 'commit') {
      let files = gitLines(ctx, ['diff', '--cached', '--name-only']);
      if (args.some((a) => a === '--all' || (/^-[^-]/.test(a) && a.includes('a')))) files = files.concat(gitLines(ctx, ['diff', '--name-only']));
      const bad = files.find(isEnvFile);
      if (bad) return envMsg(bad);
    }
  }
  return null;
}

function normSpec(spec) {
  return path.posix.normalize(String(spec).replace(/\\/g, '/')).replace(/^\.\//, '').replace(/\/$/, '');
}

function pathspecCovers(spec, file) {
  const s = normSpec(spec);
  if (['.', ':/', '*', ':(top)', ''].includes(s)) return true;
  if (s === file || file.startsWith(s + '/')) return true;
  if (/[*?[]/.test(s)) {
    const re = new RegExp('^' + s.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    return re.test(file) || re.test(path.posix.basename(file));
  }
  return false;
}

function checkShell(ctx, state, mode, tool, ti) {
  if (tool === 'Monitor' && typeof ti.command !== 'string') return {};
  const cmd = String(ti.command == null ? '' : ti.command);
  const a = analyzeShell(cmd, shellOpts(ctx, tool === 'PowerShell'));
  const all = a.segments.concat(a.nested || []);
  const writes = fileWrites(a);
  if (ctx.trace) ctx.trace.push(`command: ${cmd}`, ...shellLines(a));

  const secret = findSecret(cmd);
  if (secret) return deny(secretMsg(secret, 'a command'), `secrets.js (${secret})`);
  if (a.parseError) return deny(`plan-first: couldn't check this command safely (${a.parseError}). Write it more simply.`, 'shell/tokenize.js (could not read the command)');
  if (a.blocked.length) {
    const src = all.find((s) => s.blockedWhy);
    return deny(a.blocked[0], `${(src && src.by) || 'shell/analyze.js'} (always blocked)`);
  }
  if (mentionsDataDir(ctx, cmd)) return deny(PROTECTED_MSG, "paths.js (mentions plan-first's data folder)");
  if (a.protectedHit) return deny(PROTECTED_MSG, 'shell/cli.js (changes Claude Code or plugin settings)');
  if (mentionsSettings(ctx, cmd)) {
    const view = all.every((s) => s.cat === 'read' && PURE_VIEW.has(s.name)) && !writes.length;
    if (!view) return deny(PROTECTED_MSG, 'paths.js (touches Claude settings or the plugin; only viewing is allowed)');
  }
  if (a.dynamic) {
    const dyn =
      "plan-first: this command builds its own command name from a variable or $( ), so plan-first can't tell what " +
      'it runs. Write the command out in full.';
    return deny(a.risky.length ? `${riskyMsg(a.risky)}\n\n${dyn}` : dyn, 'shell/analyze.js (command name built from a variable)');
  }
  if (a.dynamicWrite) {
    return deny("plan-first: this command writes to a path built from a variable or a wildcard, so plan-first can't tell where it writes. Write the path out in full.", 'shell/analyze.js (write target built from a variable)');
  }
  if (mode.agent) {
    const ok = all.every((s) => (s.cat === 'read' || s.cat === 'test') && !s.risky) && !writes.length && !a.risky.length && !a.push;
    return ok ? {} : deny(AGENT_MSG, 'events/pre-tool.js (review agents are read-only)');
  }
  const envProblem = checkEnvCommit(ctx, all);
  if (envProblem) return deny(envProblem, 'events/pre-tool.js (checkEnvCommit: un-ignored .env)');

  if (!mode.building) {
    const blocked = [];
    for (const s of all) {
      if (s.risky) continue; // handled by `allow risky step` below
      if (s.cat === 'read' || s.cat === 'test' || s.cat === 'push') continue;
      if (s.cat === 'git-local' && mode.quick) continue;
      blocked.push(`\`${s.name || 'a variable change'}\``);
    }
    const badWrites = writes.filter((t) => !isPlanDocTarget(ctx, t) && !isTmpTarget(ctx, t));
    if (badWrites.length) blocked.push(`writing to ${badWrites.join(', ')}`);
    if (blocked.length) {
      const parts = [lockedMsg(ctx, state, `This command does more than read or run tests: ${uniq(blocked).join(', ')}.`)];
      if (a.risky.length && !riskyOk(ctx, state)) parts.push(riskyMsg(a.risky));
      if (a.push && !pushOk(ctx, state)) parts.push(pushMsg(ctx, state));
      const culprits = uniq(all.filter((s) => !s.risky && !['read', 'test', 'push'].includes(s.cat) && !(s.cat === 'git-local' && mode.quick)).map((s) => s.by || 'shell/analyze.js'));
      if (badWrites.length) culprits.push('shell/analyze.js (redirect to a file)');
      return deny(parts.join('\n\n'), `events/pre-tool.js (lock), because of: ${culprits.join(', ')}`);
    }
  }
  return requireGrants(ctx, state, { push: a.push, risky: a.risky });
}

function checkReadTool(ctx, tool, ti) {
  for (const v of [ti.file_path, ti.path, ti.pattern, ti.notebook_path]) {
    if (typeof v !== 'string' || !v) continue;
    const str = v.replace(/^~(?=[\\/]|$)/, ctx.home);
    if (/plugins[\\/]+data\b/i.test(str) || str.includes(ctx.dataDir) || /state-key/.test(str)) return deny(PROTECTED_READ_MSG, "events/pre-tool.js (checkReadTool: plan-first's private files)");
    if (path.isAbsolute(str)) {
      const base = realish(str.replace(/[*?[{].*$/, '') || path.sep);
      if (isInside(base, ctx.dataDir)) return deny(PROTECTED_READ_MSG, "events/pre-tool.js (checkReadTool: plan-first's private files)");
      // Searching a folder that contains the lock files (e.g. the home folder) could read them too.
      if (tool === 'Grep' && isInside(ctx.dataDir, base)) return deny(PROTECTED_READ_MSG, "events/pre-tool.js (checkReadTool: plan-first's private files)");
    }
  }
  return {};
}

function checkMcp(ctx, state, mode, tool, ti) {
  const m = classifyMcp(tool, ti);
  if (ctx.trace) ctx.trace.push(`mcp.js: ${tool} → server "${m.server}", kind ${m.kind}, ${m.read ? 'read' : 'write'}${m.risky ? `; destructive: ${m.risky}` : ''}`);
  if (mode.agent && !m.read) return deny(AGENT_MSG, 'events/pre-tool.js (review agents are read-only)');
  if (!m.read) {
    const secret = findSecret(collectStrings(ti).join('\n'));
    if (secret) return deny(secretMsg(secret, `a ${tool} call`), `secrets.js (${secret})`);
  }
  if (m.read) return {};
  if (m.kind === 'codehost') return requireGrants(ctx, state, { push: true, risky: m.risky ? [m.risky] : [] });
  if (m.kind === 'deploy') return requireGrants(ctx, state, { push: true, risky: m.risky ? [m.risky] : [] });
  if (m.kind === 'db' || m.kind === 'files') {
    if (!mode.building) {
      const what = m.kind === 'db' ? 'changes a database' : 'changes files or runs commands';
      return deny(lockedMsg(ctx, state, `The MCP tool ${tool} ${what}.`), `events/pre-tool.js (lock), because mcp.js classed it as ${m.kind}`);
    }
    return requireGrants(ctx, state, { risky: m.risky ? [m.risky] : [] });
  }
  // Other MCP tools (email, calendars, docs...) don't touch code; they keep
  // Claude Code's normal permission prompts. Destructive ones still need OK.
  return requireGrants(ctx, state, { risky: m.risky ? [m.risky] : [] });
}

/** Local files an Artifact call reads (to publish) or writes (`edits`, or `read` into `out_dir`). */
function artifactPaths(ctx, ti) {
  const resolve = (base, p) => path.resolve(base, String(p).replace(/^~(?=[\\/]|$)/, ctx.home));
  const root = typeof ti.root === 'string' && ti.root ? resolve(ctx.projectDir, ti.root) : ctx.projectDir;
  const sources = [];
  if (typeof ti.root === 'string' && ti.root) sources.push(root);
  if (typeof ti.file_path === 'string' && ti.file_path) sources.push(resolve(ctx.projectDir, ti.file_path));
  for (const f of Array.isArray(ti.file_paths) ? ti.file_paths : []) if (typeof f === 'string' && f) sources.push(resolve(ctx.projectDir, f));
  const files = ti.files;
  if (Array.isArray(files)) {
    for (const f of files) if (f && typeof f.path === 'string') sources.push(resolve(root, f.path));
  } else if (files && typeof files === 'object') {
    for (const v of Object.values(files)) {
      if (typeof v === 'string') sources.push(resolve(root, v));
      else if (v && typeof v.from === 'string') sources.push(resolve(root, v.from));
    }
  }
  const outDir = typeof ti.out_dir === 'string' && ti.out_dir ? resolve(ctx.projectDir, ti.out_dir) : null;
  return { sources, outDir };
}

function checkArtifact(ctx, state, mode, active, ti) {
  const action = String(ti.action || 'publish');
  if (mode.agent && !['read', 'list'].includes(action)) return deny(AGENT_MSG, 'events/pre-tool.js (review agents are read-only)');
  const { sources, outDir } = artifactPaths(ctx, ti);
  for (const abs of outDir ? sources.concat(outDir) : sources) {
    if (ctx.trace) ctx.trace.push(`artifact file: ${relInProject(ctx, realish(abs)) || abs}`);
    if (/plugins[\\/]+data\b/i.test(abs) || /state-key/.test(abs) || isInside(realish(abs), ctx.dataDir) || isProtectedPath(ctx, abs)) {
      return deny(PROTECTED_READ_MSG, "events/pre-tool.js (checkArtifact: plan-first's private files or Claude's settings)");
    }
  }
  if (outDir && action === 'read') {
    if (!mode.building) return deny(lockedMsg(ctx, state, `Saving artifact files into ${relInProject(ctx, realish(outDir)) || outDir} needs an approved plan. Leave out out_dir to save them in your scratchpad.`), 'events/pre-tool.js (lock: saving artifact files needs a plan)');
    if (!relInProject(ctx, realish(outDir)) && !isTmpTarget(ctx, outDir)) return deny(`plan-first: ${outDir} is outside this project. plan-first only lets Claude change files inside the project (and temporary folders).`, 'paths.js (outside the project)');
  }
  if (action !== 'publish') return {};
  if (Array.isArray(ti.edits) && ti.edits.length) {
    // A publish with edits also changes the file on disk, so it is checked like an edit.
    const r = checkFileTool(ctx, state, mode, active, { file_path: ti.file_path, edits: ti.edits.map((e) => ({ new_string: e && e.new_str })) });
    if (r.deny) return r;
  }
  for (const abs of sources) {
    let text = '';
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
      text = fs.readFileSync(abs, 'utf8');
    } catch (_) {
      continue;
    }
    const secret = findSecret(text);
    if (secret) return deny(secretMsg(secret, `${relInProject(ctx, realish(abs)) || abs}, which would be published`), `secrets.js (${secret})`);
  }
  const page = typeof ti.file_path === 'string' && ti.file_path ? path.resolve(ctx.projectDir, ti.file_path) : null;
  if (page && isPlanPagePath(ctx, page) && !ctx.dryRun) {
    // Re-make the page from the plan right before it is published, so the published page is exactly the plan.
    try {
      refreshPlanPages(ctx, state, relInProject(ctx, realish(page)).replace(/\.html$/i, '.md'));
    } catch (_) {
      /* publishing the existing page is still fine */
    }
  }
  return {};
}

function onPreTool(ctx) {
  const tool = String(ctx.input.tool_name || '');
  const ti = ctx.input.tool_input && typeof ctx.input.tool_input === 'object' ? ctx.input.tool_input : {};
  const state = loadState(ctx);
  const active = currentApproval(ctx, state);
  const mode = { building: !!active, quick: quickFixOk(ctx, state), agent: isPlanFirstAgent(ctx.agentType) };
  if (ctx.trace) ctx.trace.push(`tool: ${tool}`, modeLine(mode, active));

  let r = {};
  if (FILE_TOOLS.has(tool)) r = checkFileTool(ctx, state, mode, active, ti);
  else if (SHELL_TOOLS.has(tool)) r = checkShell(ctx, state, mode, tool, ti);
  else if (tool === 'CodeHost') r = mode.agent ? deny(AGENT_MSG, 'events/pre-tool.js (review agents are read-only)') : requireGrants(ctx, state, { push: true });
  else if (AGENT_TOOLS.has(tool) || tool === 'Workflow') r = mode.agent ? deny(AGENT_MSG, 'events/pre-tool.js (review agents cannot start agents)') : {};
  else if (READ_TOOLS.has(tool)) r = checkReadTool(ctx, tool, ti);
  else if (tool.startsWith('mcp__')) r = checkMcp(ctx, state, mode, tool, ti);
  else if (tool === 'Artifact') r = checkArtifact(ctx, state, mode, active, ti);

  if (r.consume) {
    if (r.consume.risky) state.risky = null;
    if (r.consume.push) state.push = null;
    if (r.consume.risky || r.consume.push) state._dirty = true;
  }
  if (state._dirty && !ctx.dryRun) saveState(ctx, state);
  ctx.decision = r.deny ? { decision: 'deny', by: r.by, reason: r.deny } : { decision: r.context ? 'allow-with-note' : 'allow', by: r.by || null, reason: r.context || null };
  if (ctx.trace) {
    ctx.trace.push(r.deny ? `decision: BLOCKED by ${r.by}` : `decision: no objection${r.by ? ` (${r.by})` : ''}${r.context ? ', with a note to Claude' : ''}`);
  }
  if (r.deny) {
    return {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r.deny },
    };
  }
  if (r.context) return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: r.context } };
  return null;
}

/** Run the PreToolUse decision without saving anything, and return how it was reached. */
function explainPreTool(ctx) {
  ctx.trace = [];
  ctx.dryRun = true;
  const output = onPreTool(ctx);
  return { ...ctx.decision, lines: ctx.trace, text: ctx.trace.join('\n'), output };
}

module.exports = { onPreTool, explainPreTool };
