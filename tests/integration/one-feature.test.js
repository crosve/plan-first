'use strict';
/** One feature at a time, `cancel plan`, and stacked parts. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  makeProject,
  ctxOf,
  assertDenied,
  setMtime,
  readyPlan,
  approve,
  finishPlan,
} = require('../helpers');

describe('one feature at a time', () => {
  test('a second plan cannot be approved while one is being built', () => {
    const P = makeProject();
    approve(P, '2026-12-28-greeting');
    readyPlan(P, '2026-12-28-dark-mode');
    // the new plan is newer than the approved one
    setMtime(P.abs('docs/plans/2026-12-28-dark-mode.md'), Date.now() - 30_000);
    P.run('subagent-stop', { agent_type: 'plan-first:senior-swe', last_assistant_message: 'VERDICT: READY' });
    P.write('docs/plans/2026-12-28-dark-mode.senior.md', 'VERDICT: READY\n');
    const r = P.say('approve plan');
    assert.match(r.systemMessage, /another plan is still being built: docs\/plans\/2026-12-28-greeting\.md/);
    assert.match(P.say('cancel plan').systemMessage, /cancelled/);
    assertDenied(P.writeTool('src/app.js'), 'locked after cancel');
    assert.match(P.say('approve plan').systemMessage, /Plan approved.*dark-mode/);
  });

  test('every message during a build reminds Claude to keep new features out', () => {
    const P = makeProject();
    approve(P);
    assert.match(ctxOf(P.say('also add a dark mode')), /One feature at a time/);
  });

  test('part 2 cannot be approved before part 1 is finished', () => {
    const P = makeProject();
    const p1 = approve(P, '2026-12-28-shop-part-1', { part: '1 of 2' });
    P.say('cancel plan');
    readyPlan(P, '2026-12-28-shop-part-2', { part: '2 of 2', buildsOn: '2026-12-28-shop-part-1.md' });
    assert.match(P.say('approve plan').systemMessage, /builds on docs\/plans\/2026-12-28-shop-part-1\.md, which isn't finished/);
    // finish part 1 properly, then part 2 is allowed
    setMtime(P.abs('docs/plans/2026-12-28-shop-part-2.md'), Date.now() - 200_000);
    setMtime(P.abs('docs/plans/2026-12-28-shop-part-2.senior.md'), Date.now() - 200_000);
    approve(P, '2026-12-28-shop-part-1', { part: '1 of 2' });
    const stop = finishPlan(P, p1);
    assert.match(stop.systemMessage, /is finished/);
    readyPlan(P, '2026-12-28-shop-part-2', { part: '2 of 2', buildsOn: '2026-12-28-shop-part-1.md' });
    assert.match(P.say('approve plan').systemMessage, /Plan approved.*part 2 of 2/);
  });
});
