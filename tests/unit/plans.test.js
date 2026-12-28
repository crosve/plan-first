'use strict';
/** Unit tests for scripts/lib/plans.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib, makeProject, ctxFor, planText, setMtime } = require('../helpers');

const P_ = lib('plans');
const { freshState } = lib('state');

describe('plans.js', () => {
  test('plan file names: dated, and never a .senior/.review/.notes file', () => {
    assert.ok(P_.isPlanName('2026-12-28-login.md'));
    for (const n of ['2026-12-28-login.senior.md', '2026-12-28-login.review.md', '2026-12-28-login.notes.md', 'backlog.md', 'login.md', '2026-12-28-x.txt']) assert.ok(!P_.isPlanName(n), n);
    assert.equal(P_.sidecar('docs/plans/x.md', 'review'), 'docs/plans/x.review.md');
  });

  test('parsePlan: sections (numbered or bold), test command, part, builds on', () => {
    const p = P_.parsePlan(planText({ part: '2 of 3', buildsOn: '`2026-01-01-a-part-1.md`' }));
    assert.deepEqual(p.missing, []);
    assert.equal(p.testCommand, 'npm test');
    assert.deepEqual(p.part, [2, 3]);
    assert.equal(p.buildsOn, '2026-01-01-a-part-1.md');
    assert.equal(P_.parsePlan('## 1. What you will get\n### **Data**\n').missing.includes('Data'), false);
    assert.equal(P_.parsePlan('Builds on: none\n').buildsOn, null);
    assert.equal(P_.parsePlan('- **Test command:** `pytest -q`').testCommand, 'pytest -q');
    assert.ok(P_.parsePlan('x [needs answer] y').needsAnswer);
    assert.equal(P_.stripTicks(' `x` '), 'x');
  });

  test('normalizePlanRef', () => {
    assert.equal(P_.normalizePlanRef('a.md'), 'docs/plans/a.md');
    assert.equal(P_.normalizePlanRef('./docs/plans/a'), 'docs/plans/a.md');
  });

  test('lastVerdict reads the last VERDICT line only', () => {
    assert.equal(P_.lastVerdict('VERDICT: READY\n...\n> **VERDICT: NOT READY**'), 'NOT READY');
    assert.equal(P_.lastVerdict('VERDICT: fail'), 'FAIL');
    assert.equal(P_.lastVerdict('no verdict here'), null);
    assert.equal(P_.lastVerdict(undefined), null);
  });

  test('testCommandProblem: only commands that can actually fail', () => {
    for (const ok of ['npm test', 'npm run lint && npm test', 'pytest -q 2>&1', 'cd api && go test ./...']) assert.equal(P_.testCommandProblem(ok), null, ok);
    for (const bad of ['', '<command>', 'TODO', 'npm test | tee x', 'npm test || true', 'npm test; true', 'npm test &', '! npm test', 'echo ok', 'true', 'npm test $(x)', 'npm test "']) {
      assert.ok(P_.testCommandProblem(bad), bad || '(empty)');
    }
  });

  test('listPlans: newest first, plans only', () => {
    const P = makeProject();
    setMtime(P.write('docs/plans/2026-01-01-old.md', 'x'), Date.now() - 100000);
    setMtime(P.write('docs/plans/2026-01-02-new.md', 'x'), Date.now() - 50000);
    P.write('docs/plans/2026-01-02-new.senior.md', 'x');
    P.write('docs/plans/backlog.md', 'x');
    const ctx = ctxFor(P);
    assert.deepEqual(P_.listPlans(ctx).map((p) => p.rel), ['docs/plans/2026-01-02-new.md', 'docs/plans/2026-01-01-old.md']);
    assert.deepEqual(P_.listPlans(ctxFor(makeProject())), [], 'no docs/plans folder');
    assert.equal(P_.readProjectFile(ctx, 'missing.md'), null);
  });

  test('currentApproval: an edited or deleted plan cancels approval', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    P.write('docs/plans/2026-01-01-x.md', 'v1');
    const s = freshState(ctx);
    s.approved = { plan: 'docs/plans/2026-01-01-x.md', hash: P_.readProjectFile(ctx, 'docs/plans/2026-01-01-x.md').hash };
    assert.ok(P_.currentApproval(ctx, s));
    P.write('docs/plans/2026-01-01-x.md', 'v2');
    assert.equal(P_.currentApproval(ctx, s), null);
    assert.match(s.notice, /cancelled because the plan changed/);
    assert.equal(s.cancelled[0].reason, 'edited');
    assert.equal(P_.currentApproval(ctx, s), null, 'stays cancelled');
  });

  test('section names are matched loosely (contractions, curly quotes, numbering)', () => {
    const t = ["## 1. What you'll get", '## Who can do what', '## What could go wrong', '## Questions and answers', '## Choices I made for you', '## Size and parts', '## How it works', '## Data', '## Security', "## How it\u2019s tested", '## How to undo it', '## Done when', '## Build steps'].join('\n');
    assert.deepEqual(P_.parsePlan(t).missing, []);
    assert.deepEqual(P_.parsePlan('## Testing\n').missing.includes('How it is tested'), true, 'a different name still counts as missing');
  });
});
