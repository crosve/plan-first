'use strict';
/** PostToolUse, PostToolUseFailure and SubagentStop: records code changes, test passes and reviewer verdicts. */

const path = require('path');
const { AGENT_TOOLS, FILE_TOOLS, PLAN_DOC_RE } = require('../constants');
const { collectStrings } = require('../mcp');
const { isPlanDocTarget, isTmpTarget, relInProject } = require('../paths');
const { currentApproval, lastVerdict } = require('../plans');
const { shellOpts } = require('../shell/options');
const { fileWrites } = require('../shell/result');
const { loadState, markCodeChange, nextSeq, saveState } = require('../state');
const { normCmd, realish } = require('../util');

// shell/analyze.js requires this module, so load it lazily to avoid a require cycle.
const analyzeShell = (...args) => require('../shell/analyze').analyzeShell(...args);

function recordVerdict(ctx, state, agentType, text) {
  const t = String(agentType || '');
  const kind = /senior-swe$/.test(t) ? 'senior' : /security-reviewer$/.test(t) ? 'security' : null;
  if (!kind) return;
  const v = lastVerdict(text);
  if (!v) return;
  if (kind === 'senior' && !['READY', 'NOT READY'].includes(v)) return;
  if (kind === 'security' && !['PASS', 'FAIL'].includes(v)) return;
  state.verdicts[kind] = { verdict: v, at: ctx.now, seq: nextSeq(state) };
}

function onPostTool(ctx, failed) {
  const tool = String(ctx.input.tool_name || '');
  const ti = ctx.input.tool_input && typeof ctx.input.tool_input === 'object' ? ctx.input.tool_input : {};
  const state = loadState(ctx);
  const active = currentApproval(ctx, state);

  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = String(ti.command || '');
    const a = analyzeShell(cmd, shellOpts(ctx, tool === 'PowerShell'));
    const all = a.segments.concat(a.nested || []);
    const writes = fileWrites(a).filter((t) => !isPlanDocTarget(ctx, t) && !isTmpTarget(ctx, t));
    const codeFree = !a.parseError && all.every((s) => ['read', 'test', 'git-local', 'push'].includes(s.cat) && !s.risky) && !writes.length;
    const isTheTest = active && normCmd(cmd) === active.testCommand && !ti.run_in_background;
    if (!codeFree) markCodeChange(ctx, state);
    if (isTheTest) {
      if (failed) state.testPass = null;
      else state.testPass = { command: active.testCommand, at: ctx.now, seq: nextSeq(state) };
      state._dirty = true;
    }
  } else if ((FILE_TOOLS.has(tool) || (tool === 'Artifact' && Array.isArray(ti.edits) && ti.edits.length)) && !failed) {
    const raw = ti.file_path || ti.notebook_path || ti.path || '';
    if (raw) {
      const abs = realish(path.isAbsolute(raw) ? raw : path.join(ctx.projectDir, raw));
      const rel = relInProject(ctx, abs);
      if (!(rel && PLAN_DOC_RE.test(rel))) markCodeChange(ctx, state);
    }
  } else if (AGENT_TOOLS.has(tool) && !failed) {
    recordVerdict(ctx, state, ti.subagent_type, collectStrings(ctx.input.tool_response).join('\n'));
  }
  if (state._dirty) saveState(ctx, state);
  return null;
}

function onSubagentStop(ctx) {
  const state = loadState(ctx);
  recordVerdict(ctx, state, ctx.input.agent_type, ctx.input.last_assistant_message);
  if (state._dirty) saveState(ctx, state);
  return null;
}

module.exports = { onPostTool, onSubagentStop };
