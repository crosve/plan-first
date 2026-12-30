'use strict';
/** Finding, reading and checking plans in docs/plans/ (sections, test command, verdicts, approval). */

const fs = require('fs');
const path = require('path');
const { PLAN_NAME_RE, REQUIRED_SECTIONS, SIDECAR_RE } = require('./constants');
const { tokenize } = require('./shell/tokenize');
const { sha256, uniq } = require('./util');

function isPlanName(base) {
  return PLAN_NAME_RE.test(base) && !SIDECAR_RE.test(base);
}

function readProjectFile(ctx, rel) {
  const abs = path.join(ctx.projectDir, rel);
  try {
    const text = fs.readFileSync(abs, 'utf8');
    const st = fs.statSync(abs);
    return { rel, abs, text, mtimeMs: st.mtimeMs, hash: sha256(text) };
  } catch (_) {
    return null;
  }
}

function listPlans(ctx) {
  const dir = path.join(ctx.projectDir, 'docs', 'plans');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
  return names
    .filter(isPlanName)
    .map((n) => {
      try {
        const st = fs.statSync(path.join(dir, n));
        return st.isFile() ? { rel: `docs/plans/${n}`, mtimeMs: st.mtimeMs } : null;
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || (a.rel < b.rel ? 1 : -1));
}

function sidecar(rel, kind) {
  return rel.replace(/\.md$/i, `.${kind}.md`);
}

function stripTicks(s) {
  return String(s || '').trim().replace(/^`+|`+$/g, '').trim();
}

/**
 * Heading names are matched loosely: case, numbering, formatting, curly quotes
 * and contractions don't matter ("What you'll get" = "What you will get").
 */
function normHeading(h) {
  return String(h)
    .replace(/^\d+[.)]\s*/, '')
    .replace(/[*_`]/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    .replace(/\byou'll\b/g, 'you will')
    .replace(/\bit's\b/g, 'it is')
    .replace(/\bcan't\b/g, 'cannot')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePlan(text) {
  const headings = new Set();
  const re = /^#{1,4}\s+(.+?)\s*#*\s*$/gm;
  let m;
  while ((m = re.exec(text))) {
    headings.add(normHeading(m[1]));
  }
  const missing = REQUIRED_SECTIONS.filter((s) => !headings.has(normHeading(s)));
  const tm = /^[ \t>*-]*(?:\*\*)?Test command:(?:\*\*)?[ \t]*(.*)$/im.exec(text);
  const pm = /^[ \t>*-]*(?:\*\*)?Part:(?:\*\*)?[ \t]*(\d+)\s*of\s*(\d+)/im.exec(text);
  const bm = /^[ \t>*-]*(?:\*\*)?Builds on:(?:\*\*)?[ \t]*(.*)$/im.exec(text);
  let buildsOn = bm ? stripTicks(bm[1]) : '';
  if (/^(none|n\/a|-|nothing|no)?\.?$/i.test(buildsOn)) buildsOn = null;
  return {
    missing,
    needsAnswer: /\[NEEDS ANSWER\]/i.test(text),
    testCommand: tm ? stripTicks(tm[1]) : '',
    part: pm ? [Number(pm[1]), Number(pm[2])] : null,
    buildsOn,
  };
}

function normalizePlanRef(v) {
  let s = stripTicks(v).replace(/^\.\//, '');
  if (!s.includes('/')) s = `docs/plans/${s}`;
  if (!/\.md$/i.test(s)) s += '.md';
  return s;
}

/** The last `VERDICT: X` line in a text, or null. */
function lastVerdict(text) {
  const re = /^[\s>*_`#-]*VERDICT:\s*\**\s*(NOT READY|READY|PASS|FAIL)\b/gim;
  let m;
  let last = null;
  while ((m = re.exec(String(text || '')))) last = m[1].toUpperCase();
  return last;
}

/** A test command must be able to fail: no pipes, ||, ;, & or tricks. */
function testCommandProblem(cmd) {
  if (!cmd || /^<.*>$/.test(cmd) || /\b(TODO|TBD)\b/i.test(cmd)) {
    return 'the plan has no real `Test command:` line in "How it is tested"';
  }
  const t = tokenize(cmd, false);
  if (t.error) return `the test command can't be read (${t.error})`;
  const bad = [...t.ops].filter((o) => o !== '&&');
  if (bad.length) {
    const names = uniq(bad.map((o) => (o === ';' ? '; or a line break' : o)));
    return `the test command uses ${names.join(', ')}, which could hide a failing test`;
  }
  if (t.substs.length) return 'the test command uses command substitution, which could hide what really runs';
  for (const seg of t.segments) {
    const first = (seg.words[0] || '').toLowerCase();
    if (first === '!') return 'the test command starts with `!`, which turns a failure into a pass';
    if (['true', ':', 'echo', 'printf', 'exit', 'false', 'sleep', 'cat', 'ls', 'test', '['].includes(first)) {
      return `the test command (\`${cmd}\`) doesn't run any tests`;
    }
  }
  return null;
}

function currentApproval(ctx, state) {
  const ap = state.approved;
  if (!ap) return null;
  const p = readProjectFile(ctx, ap.plan);
  if (p && p.hash === ap.hash) return ap;
  state.approved = null;
  state.cancelled.push({ plan: ap.plan, at: ctx.now, reason: p ? 'edited' : 'removed' });
  state.notice =
    `Approval for ${ap.plan} was cancelled because the plan ${p ? 'changed' : 'was removed'} after it was approved. ` +
    'Code is locked again. After the senior review checks the new version, the user must type `approve plan` again.';
  state._dirty = true;
  return null;
}

/**
 * Everything `approve plan` checks about a plan, as a list the user can read.
 * Each check has a plain label, whether it passed, the problems Claude is told
 * about, and a short plain-English note for the plan page.
 */
function approvalChecks(ctx, state, plan) {
  const info = parsePlan(plan.text);
  const checks = [];
  const add = (key, label, problems, note) => checks.push({ key, label, ok: !problems.length, problems, note: problems.length ? note : '' });

  add('sections', 'Every section is filled in', info.missing.length ? [`these sections are missing: ${info.missing.join(', ')}`] : [], `Missing: ${info.missing.join(', ')}.`);
  add('answers', 'No questions left open', info.needsAnswer ? ['it still has [NEEDS ANSWER] markers'] : [], 'Some answers are still needed. Look for "NEEDS ANSWER" below.');
  const tp = testCommandProblem(info.testCommand);
  add('tests', 'Has a real command that runs all the tests', tp ? [tp] : [], 'The plan needs one command that runs every test and fails when a test fails.');

  const seniorRel = sidecar(plan.rel, 'senior');
  const senior = readProjectFile(ctx, seniorRel);
  const sp = [];
  let note = 'Not reviewed yet.';
  if (!senior) sp.push(`the senior review (${seniorRel}) is missing`);
  else {
    const v = lastVerdict(senior.text);
    if (!(senior.mtimeMs > plan.mtimeMs)) {
      sp.push('the senior review is older than the plan, so the plan changed after it was reviewed');
      note = 'The plan changed after the review, so it needs reviewing again.';
    } else if (v !== 'READY') note = v === 'NOT READY' ? 'The reviewer found problems that need fixing first.' : 'The review has no verdict yet.';
    if (v !== 'READY') sp.push(`the senior review doesn't end with \`VERDICT: READY\`${v ? ` (it says ${v})` : ''}`);
  }
  const sv = state.verdicts.senior;
  if (!sv || sv.verdict !== 'READY' || !(sv.at > plan.mtimeMs)) {
    sp.push('plan-first has no record of the senior-swe agent itself returning `VERDICT: READY` for the latest version of the plan');
    if (senior && sp.length === 1) note = "plan-first didn't see the reviewer return READY for this version of the plan.";
  }
  add('review', 'Checked by the senior reviewer: READY', sp, note);

  if (info.buildsOn) {
    const prev = normalizePlanRef(info.buildsOn);
    const done = state.finished.some((f) => f.plan === prev);
    add('builds-on', `The part before it is finished (${prev})`, done ? [] : [`this part builds on ${prev}, which isn't finished yet. Parts are built one at a time, in order`], 'Parts are built one at a time, in order.');
  }
  return { info, checks, problems: checks.flatMap((c) => c.problems) };
}

module.exports = {
  isPlanName,
  approvalChecks,
  readProjectFile,
  listPlans,
  sidecar,
  parsePlan,
  normalizePlanRef,
  lastVerdict,
  testCommandProblem,
  currentApproval,
  stripTicks,
};
