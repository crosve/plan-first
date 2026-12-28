'use strict';
/** UserPromptSubmit: the exact phrases the user types to unlock things. */

const { PHRASES, QUICK_FIX_MAX_FILES } = require('../constants');
const { currentApproval, lastVerdict, listPlans, normalizePlanRef, parsePlan, readProjectFile, sidecar, testCommandProblem } = require('../plans');
const { loadState, nextSeq, saveState } = require('../state');
const { normCmd, partLabel } = require('../util');

function phraseApprovePlan(ctx, state) {
  const active = currentApproval(ctx, state);
  const list = listPlans(ctx);
  const refuse = (why) => ({ user: `Not approved: ${why}`, claude: `The plan was NOT approved: ${why} Explain this to the user in plain English and fix what's missing. Ask them to type \`approve plan\` again only when it's fixed.` });
  if (!list.length) return refuse('there is no plan in docs/plans/ yet (plans are named docs/plans/<date>-<name>.md).');
  const plan = readProjectFile(ctx, list[0].rel);
  if (!plan) return refuse(`${list[0].rel} could not be read.`);
  if (active) {
    if (active.plan === plan.rel) return { user: `${plan.rel} is already approved.`, claude: `${plan.rel} was already approved; nothing changed.` };
    return refuse(
      `another plan is still being built: ${active.plan}. plan-first works on one feature at a time. Finish that plan ` +
        'first (or the user can type `cancel plan` to stop it), then this one can be approved.'
    );
  }
  if (state.finished.some((f) => f.plan === plan.rel && f.hash === plan.hash)) {
    return refuse(`${plan.rel} is already finished. New work needs a new plan.`);
  }
  const info = parsePlan(plan.text);
  const problems = [];
  if (info.missing.length) problems.push(`these sections are missing: ${info.missing.join(', ')}`);
  if (info.needsAnswer) problems.push('it still has [NEEDS ANSWER] markers');
  const tp = testCommandProblem(info.testCommand);
  if (tp) problems.push(tp);
  const seniorRel = sidecar(plan.rel, 'senior');
  const senior = readProjectFile(ctx, seniorRel);
  if (!senior) problems.push(`the senior review (${seniorRel}) is missing`);
  else {
    if (!(senior.mtimeMs > plan.mtimeMs)) problems.push('the senior review is older than the plan, so the plan changed after it was reviewed');
    const v = lastVerdict(senior.text);
    if (v !== 'READY') problems.push(`the senior review doesn't end with \`VERDICT: READY\`${v ? ` (it says ${v})` : ''}`);
  }
  const sv = state.verdicts.senior;
  if (!sv || sv.verdict !== 'READY' || !(sv.at > plan.mtimeMs)) {
    problems.push('plan-first has no record of the senior-swe agent itself returning `VERDICT: READY` for the latest version of the plan');
  }
  if (info.buildsOn) {
    const prev = normalizePlanRef(info.buildsOn);
    if (!state.finished.some((f) => f.plan === prev)) {
      problems.push(`this part builds on ${prev}, which isn't finished yet. Parts are built one at a time, in order`);
    }
  }
  if (problems.length) return refuse(`${plan.rel} can't be approved yet: ${problems.join('; ')}.`);

  state.approved = {
    plan: plan.rel,
    hash: plan.hash,
    approvedAt: ctx.now,
    approvedSeq: nextSeq(state),
    sessionId: ctx.sessionId,
    testCommand: normCmd(info.testCommand),
    part: info.part,
    buildsOn: info.buildsOn ? normalizePlanRef(info.buildsOn) : null,
  };
  state.testPass = null;
  state._dirty = true;
  return {
    user: `Plan approved. Building is unlocked for ${plan.rel}${partLabel(state.approved)}.`,
    claude:
      `${plan.rel}${partLabel(state.approved)} is approved and building is unlocked. Follow step 4 of the plan-feature ` +
      'skill: first run the existing tests and record what already fails in ' +
      `${sidecar(plan.rel, 'notes')}, then build only what the plan says, with tests. Do not edit the plan itself: ` +
      'that cancels the approval. Pushing still needs `approve push`, and destructive commands still need ' +
      '`allow risky step`. The plan closes when ' +
      `${sidecar(plan.rel, 'review')} says \`VERDICT: PASS\` and \`${state.approved.testCommand}\` has passed, both after the last code change.`,
  };
}

function phraseQuickFix(ctx, state) {
  state.quickFix = { sessionId: ctx.sessionId, files: [], at: ctx.now };
  state._dirty = true;
  const msg = `Quick fix allowed: Claude may edit up to ${QUICK_FIX_MAX_FILES} existing files in this session. Not allowed: logins, payments, database structure, secrets, packages or deployment files.`;
  return {
    user: msg,
    claude:
      `${msg} Shell commands stay locked to reading and tests, though \`git add\` and \`git commit\` are allowed. ` +
      'Before editing, tell the user in one or two plain sentences which files you will change and what will be different. ' +
      'If the fix turns out to be bigger, stop and suggest a plan.',
  };
}

function phraseAllowRisky(ctx, state) {
  state.risky = { sessionId: ctx.sessionId, at: ctx.now };
  state._dirty = true;
  return {
    user: 'One risky step allowed: the next destructive command in this session will not be blocked by plan-first.',
    claude:
      'The user allowed ONE destructive command in this session. Use it only for the exact step you explained to them. ' +
      'Run it on its own, not chained with other commands.',
  };
}

function phraseApprovePush(ctx, state) {
  state.push = { sessionId: ctx.sessionId, at: ctx.now, changeSeq: state.lastChange ? state.lastChange.seq : 0 };
  state._dirty = true;
  return {
    user: 'One push or pull request allowed in this session. Any new code change cancels it. A force push also needs `allow risky step`.',
    claude:
      'The user approved ONE push or pull request in this session, for exactly what you showed them. Run it as a ' +
      'single command. Any code change before then cancels this approval. Never force push unless the user also typed ' +
      '`allow risky step`.',
  };
}

function phraseCancelPlan(ctx, state) {
  const active = currentApproval(ctx, state);
  if (!active) return { user: 'There is no approved plan to cancel. Code is locked.', claude: 'There was no approved plan; code is locked.' };
  state.cancelled.push({ plan: active.plan, at: ctx.now, reason: 'cancelled by the user' });
  state.approved = null;
  state._dirty = true;
  return {
    user: `Plan ${active.plan} cancelled. Code is locked again.`,
    claude: `The user cancelled ${active.plan}. Code is locked again. Don't continue building it. Ask what they want to do next.`,
  };
}

const NEAR_MISS_RE = /^(ok|okay|k|yes|yep|yeah|y|sure|lgtm|go|go ahead|do it|ship it|push it|approved?|approve|looks good|sounds good|fine|proceed|continue|build it|merge it|deploy it|confirmed?)[.!]*$/;

function onPrompt(ctx) {
  const raw = typeof ctx.input.prompt === 'string' ? ctx.input.prompt : '';
  const norm = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  const state = loadState(ctx);
  const which = PHRASES[norm];
  if (which) {
    const handlers = {
      approvePlan: phraseApprovePlan,
      quickFix: phraseQuickFix,
      allowRisky: phraseAllowRisky,
      approvePush: phraseApprovePush,
      cancelPlan: phraseCancelPlan,
    };
    const r = handlers[which](ctx, state);
    saveState(ctx, state);
    return {
      systemMessage: `plan-first: ${r.user}`,
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `plan-first: the user typed \`${norm}\`. ${r.claude}` },
    };
  }
  const lines = [];
  const found = Object.keys(PHRASES).find((p) => norm.includes(p));
  if (found) {
    lines.push(
      `plan-first: the user's message contains "${found}" but not as the whole message, so NOTHING was unlocked. ` +
        `If they meant it, ask them to send exactly \`${found}\` on its own.`
    );
  } else if (NEAR_MISS_RE.test(norm)) {
    lines.push(
      `plan-first: "${raw.trim()}" is not one of plan-first's phrases, so nothing was unlocked. If you are waiting ` +
        'for approval, tell the user the exact phrase to type: `approve plan` for a plan, `approve push` for a push.'
    );
  }
  const active = currentApproval(ctx, state);
  if (active) {
    lines.push(
      `plan-first: active plan ${active.plan}${partLabel(active)}. One feature at a time: if this message asks for ` +
        'something the plan does not cover, do not add it. Suggest finishing this plan first and doing the new idea as ' +
        'its own plan and pull request (note it in docs/plans/backlog.md meanwhile).'
    );
  }
  if (state.notice) {
    lines.push(`plan-first: ${state.notice}`);
    state.notice = null;
    state._dirty = true;
  }
  if (state._dirty) saveState(ctx, state);
  return lines.length ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: lines.join('\n') } } : null;
}

module.exports = { onPrompt };
