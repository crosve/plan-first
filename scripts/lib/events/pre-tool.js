'use strict';
/** PreToolUse: decides whether an edit, command or MCP call may go ahead. */

const fs = require('fs');
const path = require('path');
const { AGENT_TOOLS, FILE_TOOLS, PLAN_DOC_RE, QUICK_FIX_MAX_FILES, READ_TOOLS, SHELL_TOOLS } = require('../constants');
const { classifyMcp, collectStrings } = require('../mcp');
const { AGENT_MSG, PROTECTED_MSG, PROTECTED_READ_MSG, deny, envMsg, lockedMsg, pushMsg, requireGrants, riskyMsg, secretMsg } = require('../messages');
const { isEnvFile, isPlanDocTarget, isProtectedPath, isTmpTarget, mentionsDataDir, mentionsSettings, quickFixBlockedReason, relInProject } = require('../paths');
const { currentApproval, sidecar } = require('../plans');
const { gitIgnored, gitLines } = require('../repo');
const { findSecret } = require('../secrets');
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
  if (!raw) return deny("plan-first: this edit has no file path, so it can't be checked.");
  const abs = realish(path.isAbsolute(raw) ? raw : path.join(ctx.projectDir, raw));
  const rel = relInProject(ctx, abs);
  const content = [ti.content, ti.new_string, ti.new_source, ...(Array.isArray(ti.edits) ? ti.edits.map((e) => e && e.new_string) : [])]
    .filter((x) => typeof x === 'string')
    .join('\n');

  if (isProtectedPath(ctx, abs)) return deny(PROTECTED_MSG);
  if (mode.agent) return deny(AGENT_MSG);
  const secret = findSecret(content);
  if (secret && !(isEnvFile(abs) && gitIgnored(ctx, abs))) return deny(secretMsg(secret, rel || abs));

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
      return mode.building ? {} : deny(lockedMsg(ctx, state, `Writing ${abs} needs an approved plan (while locked, only docs/plans/ can be written).`));
    }
    return deny(`plan-first: ${abs} is outside this project. plan-first only lets Claude change files inside the project (and temporary folders).`);
  }
  if (mode.building) return {};
  if (mode.quick) {
    if (!fs.existsSync(abs)) return deny('plan-first: `quick fix` only covers files that already exist. Creating a new file needs a plan.');
    const why = quickFixBlockedReason(rel);
    if (why) return deny(`plan-first: \`quick fix\` can't touch ${why} (${rel}). That needs a plan the user approves.`);
    const files = new Set(state.quickFix.files || []);
    if (!files.has(rel) && files.size >= QUICK_FIX_MAX_FILES) {
      return deny(`plan-first: \`quick fix\` allows up to ${QUICK_FIX_MAX_FILES} files and has already used ${[...files].join(', ')}. A bigger change needs a plan.`);
    }
    files.add(rel);
    state.quickFix.files = [...files];
    state._dirty = true;
    return {};
  }
  return deny(lockedMsg(ctx, state, `Changing ${rel} needs an approved plan.`));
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

  const secret = findSecret(cmd);
  if (secret) return deny(secretMsg(secret, 'a command'));
  if (a.parseError) return deny(`plan-first: couldn't check this command safely (${a.parseError}). Write it more simply.`);
  if (a.blocked.length) return deny(a.blocked[0]);
  if (mentionsDataDir(ctx, cmd) || a.protectedHit) return deny(PROTECTED_MSG);
  if (mentionsSettings(ctx, cmd)) {
    const view = all.every((s) => s.cat === 'read' && PURE_VIEW.has(s.name)) && !writes.length;
    if (!view) return deny(PROTECTED_MSG);
  }
  if (a.dynamic) {
    const dyn =
      "plan-first: this command builds its own command name from a variable or $( ), so plan-first can't tell what " +
      'it runs. Write the command out in full.';
    return deny(a.risky.length ? `${riskyMsg(a.risky)}\n\n${dyn}` : dyn);
  }
  if (a.dynamicWrite) {
    return deny("plan-first: this command writes to a path built from a variable or a wildcard, so plan-first can't tell where it writes. Write the path out in full.");
  }
  if (mode.agent) {
    const ok = all.every((s) => (s.cat === 'read' || s.cat === 'test') && !s.risky) && !writes.length && !a.risky.length && !a.push;
    return ok ? {} : deny(AGENT_MSG);
  }
  const envProblem = checkEnvCommit(ctx, all);
  if (envProblem) return deny(envProblem);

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
      return deny(parts.join('\n\n'));
    }
  }
  return requireGrants(ctx, state, { push: a.push, risky: a.risky });
}

function checkReadTool(ctx, tool, ti) {
  for (const v of [ti.file_path, ti.path, ti.pattern, ti.notebook_path]) {
    if (typeof v !== 'string' || !v) continue;
    const str = v.replace(/^~(?=[\\/]|$)/, ctx.home);
    if (/plugins[\\/]+data\b/i.test(str) || str.includes(ctx.dataDir) || /state-key/.test(str)) return deny(PROTECTED_READ_MSG);
    if (path.isAbsolute(str)) {
      const base = realish(str.replace(/[*?[{].*$/, '') || path.sep);
      if (isInside(base, ctx.dataDir)) return deny(PROTECTED_READ_MSG);
      // Searching a folder that contains the lock files (e.g. the home folder) could read them too.
      if (tool === 'Grep' && isInside(ctx.dataDir, base)) return deny(PROTECTED_READ_MSG);
    }
  }
  return {};
}

function checkMcp(ctx, state, mode, tool, ti) {
  const m = classifyMcp(tool, ti);
  if (mode.agent && !m.read) return deny(AGENT_MSG);
  if (!m.read) {
    const secret = findSecret(collectStrings(ti).join('\n'));
    if (secret) return deny(secretMsg(secret, `a ${tool} call`));
  }
  if (m.read) return {};
  if (m.kind === 'codehost') return requireGrants(ctx, state, { push: true, risky: m.risky ? [m.risky] : [] });
  if (m.kind === 'deploy') return requireGrants(ctx, state, { push: true, risky: m.risky ? [m.risky] : [] });
  if (m.kind === 'db' || m.kind === 'files') {
    if (!mode.building) {
      const what = m.kind === 'db' ? 'changes a database' : 'changes files or runs commands';
      return deny(lockedMsg(ctx, state, `The MCP tool ${tool} ${what}.`));
    }
    return requireGrants(ctx, state, { risky: m.risky ? [m.risky] : [] });
  }
  // Other MCP tools (email, calendars, docs...) don't touch code; they keep
  // Claude Code's normal permission prompts. Destructive ones still need OK.
  return requireGrants(ctx, state, { risky: m.risky ? [m.risky] : [] });
}

function onPreTool(ctx) {
  const tool = String(ctx.input.tool_name || '');
  const ti = ctx.input.tool_input && typeof ctx.input.tool_input === 'object' ? ctx.input.tool_input : {};
  const state = loadState(ctx);
  const active = currentApproval(ctx, state);
  const mode = { building: !!active, quick: quickFixOk(ctx, state), agent: isPlanFirstAgent(ctx.agentType) };

  let r = {};
  if (FILE_TOOLS.has(tool)) r = checkFileTool(ctx, state, mode, active, ti);
  else if (SHELL_TOOLS.has(tool)) r = checkShell(ctx, state, mode, tool, ti);
  else if (tool === 'CodeHost') r = mode.agent ? deny(AGENT_MSG) : requireGrants(ctx, state, { push: true });
  else if (AGENT_TOOLS.has(tool) || tool === 'Workflow') r = mode.agent ? deny(AGENT_MSG) : {};
  else if (READ_TOOLS.has(tool)) r = checkReadTool(ctx, tool, ti);
  else if (tool.startsWith('mcp__')) r = checkMcp(ctx, state, mode, tool, ti);

  if (r.consume) {
    if (r.consume.risky) state.risky = null;
    if (r.consume.push) state.push = null;
    if (r.consume.risky || r.consume.push) state._dirty = true;
  }
  if (state._dirty) saveState(ctx, state);
  if (r.deny) {
    return {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r.deny },
    };
  }
  if (r.context) return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: r.context } };
  return null;
}

module.exports = { onPreTool };
