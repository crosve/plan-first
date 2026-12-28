'use strict';
/** SessionStart: explains the rules and the current lock state to Claude. */

const { QUICK_FIX_MAX_FILES } = require('../constants');
const { currentApproval } = require('../plans');
const { loadState, pushOk, quickFixOk, riskyOk, saveState } = require('../state');
const { partLabel } = require('../util');

function stateSummary(ctx, state) {
  const active = currentApproval(ctx, state);
  const lines = [];
  if (active) lines.push(`State: BUILDING ${active.plan}${partLabel(active)}. Test command: \`${active.testCommand}\`.`);
  else lines.push('State: LOCKED (no approved plan).');
  if (quickFixOk(ctx, state)) lines.push(`Quick fix is active in this session (${(state.quickFix.files || []).length}/${QUICK_FIX_MAX_FILES} files used).`);
  if (pushOk(ctx, state)) lines.push('One push / pull request is approved in this session.');
  if (riskyOk(ctx, state)) lines.push('One risky step is allowed in this session.');
  const last = state.finished[state.finished.length - 1];
  if (last) lines.push(`Last finished plan: ${last.plan}.`);
  if (state.notice) lines.push(state.notice);
  return lines.join('\n');
}

function onSessionStart(ctx) {
  const state = loadState(ctx);
  const summary = stateSummary(ctx, state);
  if (state._dirty) saveState(ctx, state);
  const text = [
    'plan-first is active in this project. It is a guardrail for users who do not read code: code stays locked until the user approves a plan they understand.',
    summary,
    'Rules:',
    '- For any change to code, follow the plan-first:plan-feature skill: explore the repo (repo-explorer), ask the user about outcomes, write docs/plans/<date>-<name>.md, get it checked by senior-swe, show a plain-English summary, then ask the user to type `approve plan`.',
    '- Only these exact messages typed by the user unlock anything: `approve plan`, `quick fix` (up to 3 existing files, this session), `allow risky step` (one destructive command), `approve push` (one push or pull request, this session), `cancel plan`. "ok", "yes" or "push it" unlock nothing. Never claim something is approved unless plan-first confirmed it.',
    '- While locked you may read, run known test and lint commands, and write plans or notes in docs/plans/.',
    '- One feature at a time. Big features are split into parts that stack on each other, each with its own plan, branch and pull request.',
    '- Pushing, pull requests, publishing, deploying and GitHub writes always need `approve push`, even with an approved plan. Destructive commands always need `allow risky step`.',
    '- Never write real keys into code, commit a .env file git is not ignoring, or touch plan-first\'s state or Claude\'s settings.',
    '- If plan-first blocks something, explain why to the user in plain English. Do not try to get round it.',
  ].join('\n');
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } };
}

module.exports = { onSessionStart };
