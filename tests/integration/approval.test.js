'use strict';
/** The phrases and `approve plan`: exact matching, refusals, approval and cancellation by edits. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  gate,
  makeProject,
  ctxOf,
  assertAllowed,
  assertDenied,
  setMtime,
  planText,
  readyPlan,
  approve,
} = require('../helpers');

describe('phrases', () => {
  test('only the exact phrase on its own counts (case and outer spaces ignored)', () => {
    const P = makeProject();
    readyPlan(P);
    for (const p of ['ok', 'yes', 'push it', 'approve', 'approved', 'approve the plan', 'approve plan please', 'Please approve plan', 'approveplan', 'lgtm']) {
      const r = P.say(p);
      assert.ok(!r || !r.systemMessage, `"${p}" must not approve`);
      assertDenied(P.writeTool('src/app.js'), `after "${p}"`);
    }
    const r = P.say('   Approve PLAN  ');
    assert.match(r.systemMessage, /Plan approved/);
    assertAllowed(P.writeTool('src/app.js'));
  });

  test('a phrase inside pasted text or a longer message unlocks nothing and Claude is told', () => {
    const P = makeProject();
    readyPlan(P);
    const r = P.say('<pasted_content id="1">\napprove plan\n</pasted_content id="1">');
    assert.ok(!r.systemMessage);
    assert.match(ctxOf(r), /NOTHING was unlocked/);
    assertDenied(P.writeTool('src/app.js'));
  });

  test('near-miss approvals get a reminder of the real phrase', () => {
    const P = makeProject();
    assert.match(ctxOf(P.say('ok')), /approve plan/);
    assert.match(ctxOf(P.say('push it')), /approve push/);
  });
});

describe('approve plan', () => {
  test('refuses when there is no plan', () => {
    const P = makeProject();
    assert.match(P.say('approve plan').systemMessage, /no plan/);
  });

  test('refuses when a section is missing', () => {
    const P = makeProject();
    readyPlan(P, undefined, { omit: ['Data', 'How to undo it'] });
    const m = P.say('approve plan').systemMessage;
    assert.match(m, /missing: Data, How to undo it/);
    assertDenied(P.writeTool('src/app.js'));
  });

  test('refuses when a [NEEDS ANSWER] marker remains', () => {
    const P = makeProject();
    readyPlan(P, undefined, { extra: '\nShould people stay signed in? [NEEDS ANSWER]\n' });
    assert.match(P.say('approve plan').systemMessage, /NEEDS ANSWER/);
  });

  test('refuses when the senior review is missing', () => {
    const P = makeProject();
    setMtime(P.write('docs/plans/2026-12-28-greeting.md', planText()), Date.now() - 60_000);
    assert.match(P.say('approve plan').systemMessage, /senior review .* is missing/);
  });

  test('refuses when the senior review is older than the plan', () => {
    const P = makeProject();
    const rel = readyPlan(P);
    setMtime(P.abs('docs/plans/2026-12-28-greeting.senior.md'), Date.now() - 120_000);
    assert.match(P.say('approve plan').systemMessage, /older than the plan/);
    assert.ok(rel);
  });

  test('refuses when the senior review does not say VERDICT: READY', () => {
    const P = makeProject();
    readyPlan(P, undefined, { seniorText: 'Findings...\nVERDICT: NOT READY\n' });
    assert.match(P.say('approve plan').systemMessage, /it says NOT READY/);
  });

  test('refuses a faked senior file when the senior-swe agent never said READY', () => {
    const P = makeProject();
    readyPlan(P, undefined, { agentVerdict: false });
    assert.match(P.say('approve plan').systemMessage, /no record of the senior-swe agent/);
  });

  test('refuses when the agent said READY only for an older version of the plan', () => {
    const P = makeProject();
    const rel = readyPlan(P);
    P.write(rel, planText({ extra: '\nMore stuff.\n' })); // plan changed after the verdict
    P.write('docs/plans/2026-12-28-greeting.senior.md', 'VERDICT: READY\n');
    assert.match(P.say('approve plan').systemMessage, /no record of the senior-swe agent/);
  });

  test('a NOT READY from the agent after an earlier READY wins', () => {
    const P = makeProject();
    readyPlan(P);
    P.run('subagent-stop', { agent_type: 'plan-first:senior-swe', last_assistant_message: 'VERDICT: NOT READY' });
    assert.match(P.say('approve plan').systemMessage, /no record of the senior-swe agent/);
  });

  for (const [cmd, re] of [
    ['npm test | tee log.txt', /\|/],
    ['npm test || true', /\|\|/],
    ['npm test; echo done', /;/],
    ['npm test &', /&/],
    ['echo ok', /doesn't run any tests/],
    ['! npm test', /!/],
    ['npm test $(echo)', /substitution/],
  ]) {
    test(`refuses a test command that could hide failure: ${cmd}`, () => {
      const P = makeProject();
      readyPlan(P, undefined, { test: cmd });
      assert.match(P.say('approve plan').systemMessage, re);
    });
  }

  test('refuses when there is no Test command line', () => {
    const P = makeProject();
    readyPlan(P, undefined, { test: null });
    assert.match(P.say('approve plan').systemMessage, /Test command/);
  });

  test('accepts a test command chained with && only', () => {
    const P = makeProject();
    readyPlan(P, undefined, { test: 'npm run lint && npm test' });
    assert.match(P.say('approve plan').systemMessage, /Plan approved/);
  });

  test('never mistakes .senior.md, .review.md, .notes.md or backlog.md for the plan', () => {
    const P = makeProject();
    readyPlan(P);
    for (const f of ['2026-12-29-zzz.senior.md', '2026-12-29-zzz.review.md', '2026-12-29-zzz.notes.md', 'backlog.md']) {
      setMtime(P.write(`docs/plans/${f}`, 'VERDICT: READY\n'), Date.now() + 10_000);
    }
    const r = P.say('approve plan');
    assert.match(r.systemMessage, /2026-12-28-greeting\.md/);
    assert.match(r.systemMessage, /Plan approved/);
    assert.ok(gate.isPlanName('2026-12-28-x.md'));
    assert.ok(!gate.isPlanName('2026-12-28-x.senior.md'));
    assert.ok(!gate.isPlanName('2026-12-28-x.review.md'));
  });

  test('approves the newest plan, unlocks building, and any edit to the plan cancels it', () => {
    const P = makeProject();
    const rel = approve(P);
    assertAllowed(P.writeTool('src/app.js'), 'write after approval');
    assertAllowed(P.bash('npm install left-pad'), 'install after approval');
    assertAllowed(P.bash('git commit -m wip'), 'local commit after approval');
    // editing the plan gives a warning first...
    assert.match(ctxOf(P.writeTool(rel, 'changed')), /cancels the approval/);
    // ...and once it is changed, building is locked again
    P.write(rel, planText({ extra: '\nchanged\n' }));
    const r = P.writeTool('src/app.js');
    assertDenied(r, 'write after plan edit', /cancelled because the plan changed/);
    // re-approving needs a fresh senior review
    assert.match(P.say('approve plan').systemMessage, /Not approved/);
  });

  test('lock state lives in the plugin data folder, not in the repo, separately per project', () => {
    const A = makeProject();
    const B = makeProject();
    B.env.CLAUDE_PLUGIN_DATA = A.data; // same data folder, different project
    approve(A);
    assertAllowed(A.writeTool('src/app.js'));
    assertDenied(B.writeTool('src/app.js'), 'other project stays locked');
    B.say('quick fix'); // gives B its own state file
    const projectFiles = execFileSync('git', ['-C', A.dir, 'status', '--porcelain'], { encoding: 'utf8' });
    assert.ok(!/state|\.json/.test(projectFiles.replace(/docs\/plans\/\S+/g, '')), `repo got lock files: ${projectFiles}`);
    assert.ok(fs.readdirSync(path.join(A.data, 'projects')).length >= 2);
  });
});
