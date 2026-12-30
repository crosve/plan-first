#!/usr/bin/env node
'use strict';
/**
 * plan-first gate: the lock behind the plan-first Claude Code plugin.
 *
 * Node.js only, no dependencies. hooks/hooks.json runs it as
 *     node gate.js <event>
 * where <event> is one of:
 *     session-start, prompt, pre-tool, post-tool, post-tool-failure,
 *     subagent-stop, stop
 * It reads the hook input (JSON) on stdin and prints the hook's answer (JSON)
 * on stdout. It never prints an "allow" decision: when it has no objection it
 * stays silent, so Claude Code's normal permission prompts still apply.
 *
 * The logic lives in scripts/lib/ (see lib/README.md for the map). This file
 * only reads the hook input, calls the right event handler and prints the answer.
 *
 * This is a guardrail, not a security barrier. It reads commands as text and
 * cannot see what project scripts do once they are running.
 */

const fs = require('fs');
const { PHRASES, REQUIRED_SECTIONS } = require('./lib/constants');
const { onPostTool, onSubagentStop } = require('./lib/events/post-tool');
const { explainPreTool, onPreTool } = require('./lib/events/pre-tool');
const { onPrompt } = require('./lib/events/prompt');
const { onSessionStart } = require('./lib/events/session-start');
const { onStop } = require('./lib/events/stop');
const { classifyMcp } = require('./lib/mcp');
const { quickFixBlockedReason } = require('./lib/paths');
const { refreshPlanPages } = require('./lib/plan-view');
const { isPlanName, lastVerdict, parsePlan, testCommandProblem } = require('./lib/plans');
const { findSecret } = require('./lib/secrets');
const { analyzeShell } = require('./lib/shell/analyze');
const { destructiveSql } = require('./lib/shell/sql');
const { tokenize } = require('./lib/shell/tokenize');
const { makeCtx, withStateLock } = require('./lib/state');

function run(event, input, env, opts) {
  input = input && typeof input === 'object' ? input : {};
  const ctx = makeCtx(input, env || process.env, opts || {});
  return withStateLock(ctx, () => {
    const out = dispatch(event, ctx);
    if (PAGE_EVENTS.has(event)) refreshPages(ctx);
    return out;
  });
}

// After these events the plan, its reviews or its approval may have changed, so the plan page is brought up to date.
const PAGE_EVENTS = new Set(['session-start', 'prompt', 'post-tool', 'subagent-stop', 'stop']);

function refreshPages(ctx) {
  try {
    refreshPlanPages(ctx);
  } catch (_) {
    // The page is a convenience. A failure to write it must never break the lock.
  }
}

function dispatch(event, ctx) {
  switch (event) {
    case 'session-start':
      return onSessionStart(ctx);
    case 'prompt':
      return onPrompt(ctx);
    case 'pre-tool':
      return onPreTool(ctx);
    case 'post-tool':
      return onPostTool(ctx, false);
    case 'post-tool-failure':
      return onPostTool(ctx, true);
    case 'subagent-stop':
      return onSubagentStop(ctx);
    case 'stop':
      return onStop(ctx);
    default:
      throw new Error(`unknown event "${event}"`);
  }
}

/**
 * Explain how plan-first would decide a PreToolUse call, without saving
 * anything. Returns { decision, by, reason, lines, text }.
 */
function explain(input, env, opts) {
  input = input && typeof input === 'object' ? input : {};
  const ctx = makeCtx(input, env || process.env, opts || {});
  return explainPreTool(ctx);
}

const EXPLAIN_USAGE = `Usage: node scripts/gate.js explain [--powershell] "<command>"

Shows how plan-first would treat a shell command in the current folder: which
module classified each part, and which rule made the final decision. Nothing is
run and nothing is saved. Set CLAUDE_PLUGIN_DATA to the plugin's data folder to
see the real lock state (for example ~/.claude/plugins/data/plan-first-plan-first-local).`;

function explainCli(argv) {
  const ps = argv.includes('--powershell');
  const command = argv.filter((a) => a !== '--powershell').join(' ');
  if (!command || argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(EXPLAIN_USAGE + '\n');
    return 0;
  }
  const r = explain({ session_id: 'explain', cwd: process.cwd(), tool_name: ps ? 'PowerShell' : 'Bash', tool_input: { command } }, { ...process.env, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR || process.cwd() });
  process.stdout.write(r.text + '\n');
  if (r.decision === 'deny') process.stdout.write(`\nWhat Claude would be told:\n${r.reason}\n`);
  return 0;
}

function fail(event, msg) {
  if (event === 'pre-tool' || !event) {
    process.stderr.write(`plan-first: the lock could not check this action (${msg}), so it was blocked to be safe.\n`);
    process.exit(2);
  }
  process.stderr.write(`plan-first: ${msg}\n`);
  process.exit(1);
}

function main() {
  const event = process.argv[2] || '';
  if (event === 'explain') process.exit(explainCli(process.argv.slice(3)));
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch (_) {
    raw = '';
  }
  let input;
  try {
    input = raw.trim() ? JSON.parse(raw) : {};
  } catch (_) {
    fail(event, 'the hook input was not valid JSON');
    return;
  }
  let out;
  try {
    out = run(event, input);
  } catch (e) {
    fail(event, (e && e.message) || String(e));
    return;
  }
  if (out) process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

if (require.main === module) main();

module.exports = {
  run,
  explain,
  tokenize,
  analyzeShell,
  classifyMcp,
  testCommandProblem,
  findSecret,
  parsePlan,
  lastVerdict,
  isPlanName,
  destructiveSql,
  quickFixBlockedReason,
  REQUIRED_SECTIONS,
  PHRASES,
};
