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
const { onPreTool } = require('./lib/events/pre-tool');
const { onPrompt } = require('./lib/events/prompt');
const { onSessionStart } = require('./lib/events/session-start');
const { onStop } = require('./lib/events/stop');
const { classifyMcp } = require('./lib/mcp');
const { quickFixBlockedReason } = require('./lib/paths');
const { isPlanName, lastVerdict, parsePlan, testCommandProblem } = require('./lib/plans');
const { findSecret } = require('./lib/secrets');
const { analyzeShell } = require('./lib/shell/analyze');
const { destructiveSql } = require('./lib/shell/sql');
const { tokenize } = require('./lib/shell/tokenize');
const { makeCtx } = require('./lib/state');

function run(event, input, env, opts) {
  input = input && typeof input === 'object' ? input : {};
  const ctx = makeCtx(input, env || process.env, opts || {});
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
