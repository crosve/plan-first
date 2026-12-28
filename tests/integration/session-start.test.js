'use strict';
/** SessionStart: the rules and current state given to Claude. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  makeProject,
  ctxOf,
  approve,
  finishPlan,
} = require('../helpers');

describe('session start', () => {
  test('explains the rules and the current state', () => {
    const P = makeProject();
    let t = ctxOf(P.run('session-start', { source: 'startup' }));
    assert.match(t, /LOCKED/);
    for (const p of ['approve plan', 'quick fix', 'allow risky step', 'approve push', 'cancel plan']) assert.ok(t.includes(p), p);
    approve(P);
    t = ctxOf(P.run('session-start', { source: 'resume' }));
    assert.match(t, /BUILDING docs\/plans\/2026-12-28-greeting\.md/);
  });

  test('lists active grants, the last finished plan and notices', () => {
    const P = makeProject();
    const rel = approve(P);
    finishPlan(P, rel);
    P.say('quick fix');
    P.say('approve push');
    P.say('allow risky step');
    const t = ctxOf(P.run('session-start', { source: 'resume' }));
    assert.match(t, /Quick fix is active in this session \(0\/3 files used\)/);
    assert.match(t, /One push \/ pull request is approved/);
    assert.match(t, /One risky step is allowed/);
    assert.match(t, new RegExp(`Last finished plan: ${rel}`));
    assert.match(t, /finished and code is locked again/);
  });
});
