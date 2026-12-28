'use strict';
/** Stop: closes a finished plan, or reminds Claude once per turn what is missing. */

const { currentApproval, lastVerdict, readProjectFile, sidecar } = require('../plans');
const { loadState, saveState } = require('../state');
const { partLabel } = require('../util');

function finishStatus(ctx, state, active) {
  const missing = [];
  const change = state.lastChange && state.lastChange.seq > (active.approvedSeq || 0) ? state.lastChange : { seq: active.approvedSeq || 0, at: active.approvedAt };
  const reviewRel = sidecar(active.plan, 'review');
  const review = readProjectFile(ctx, reviewRel);
  if (!review) missing.push(`the security review file (${reviewRel}) hasn't been written`);
  else {
    if (lastVerdict(review.text) !== 'PASS') missing.push(`${reviewRel} doesn't end with \`VERDICT: PASS\``);
    if (!(review.mtimeMs > change.at)) missing.push(`${reviewRel} is older than the last code change`);
  }
  const sec = state.verdicts.security;
  if (!sec || sec.verdict !== 'PASS' || !(sec.seq > change.seq)) missing.push("the security-reviewer agent hasn't returned `VERDICT: PASS` since the last code change");
  const tp = state.testPass;
  if (!tp || tp.command !== active.testCommand || !(tp.seq > change.seq)) {
    missing.push(`the full test command (\`${active.testCommand}\`) hasn't passed since the last code change (run it exactly, in the foreground)`);
  }
  return missing;
}

function onStop(ctx) {
  const state = loadState(ctx);
  const active = currentApproval(ctx, state);
  if (!active) {
    if (state._dirty) saveState(ctx, state);
    return null;
  }
  const missing = finishStatus(ctx, state, active);
  if (!missing.length) {
    state.finished.push({ plan: active.plan, hash: active.hash, finishedAt: ctx.now, part: active.part || null });
    state.approved = null;
    state.testPass = null;
    const next = active.part && active.part[0] < active.part[1] ? ` If this was part ${active.part[0]} of ${active.part[1]}, plan part ${active.part[0] + 1} next, on a new branch on top of this one.` : '';
    state.notice = `Plan ${active.plan} is finished and code is locked again.${next}`;
    saveState(ctx, state);
    return {
      systemMessage: `plan-first: ${active.plan} is finished. The security review passed and the full test command passed after the last code change. Code is locked again.`,
    };
  }
  // Claude is already continuing because of a Stop hook: never block again (no loops),
  // but the check above still closes the plan if that continuation finished the work.
  if (ctx.input.stop_hook_active) {
    if (state._dirty) saveState(ctx, state);
    return null;
  }
  const key = `${ctx.sessionId}:${ctx.input.prompt_id || 'turn'}`;
  if (state.remindedKey === key) {
    if (state._dirty) saveState(ctx, state);
    return null;
  }
  state.remindedKey = key;
  saveState(ctx, state);
  return {
    decision: 'block',
    reason:
      `plan-first: the approved plan ${active.plan}${partLabel(active)} isn't finished yet: ${missing.join('; ')}. ` +
      'Finish these steps. If you are waiting for the user, or something is stuck, tell them in plain English what is ' +
      'left and stop. (plan-first reminds you once per turn.)',
  };
}

module.exports = { onStop };
