'use strict';
/** Unit tests for scripts/lib/messages.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib, makeProject, ctxFor, gate } = require('../helpers');

const msg = lib('messages');
const { shellLines, modeLine } = lib('explain');
const { analyzeShell } = lib('shell/analyze');
const { freshState, markCodeChange } = lib('state');

describe('messages.js', () => {
  test('deny names the deciding module', () => {
    assert.deepEqual(msg.deny('no', 'shell/git.js'), { deny: 'no', by: 'shell/git.js' });
    assert.equal(msg.deny('no').by, 'unknown');
  });

  test('requireGrants: blocks without grants, uses them once given', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    const s = freshState(ctx);
    const r = msg.requireGrants(ctx, s, { push: true, risky: ['force push'] });
    assert.match(r.deny, /destructive step/);
    assert.match(r.deny, /approve push/);
    assert.match(r.by, /messages\.js/);
    s.push = { sessionId: ctx.sessionId, changeSeq: 0 };
    s.risky = { sessionId: ctx.sessionId };
    const ok = msg.requireGrants(ctx, s, { push: true, risky: ['force push'] });
    assert.deepEqual(ok.consume, { risky: true, push: true });
    assert.match(ok.by, /allow risky step.*approve push/);
    assert.equal(msg.requireGrants(ctx, s, {}).by, null, 'nothing needed');
  });

  test('pushMsg explains a cancelled approval; lockedMsg includes notices', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    const s = freshState(ctx);
    s.push = { sessionId: ctx.sessionId, changeSeq: 0 };
    markCodeChange(ctx, s);
    assert.match(msg.pushMsg(ctx, s), /cancelled because code changed/);
    s.notice = 'Plan X finished.';
    assert.match(msg.lockedMsg(ctx, s, 'detail'), /detail[\s\S]*Plan X finished/);
    assert.match(msg.secretMsg('an AWS key', 'x.js'), /AWS key written into x\.js/);
    assert.match(msg.envMsg('.env'), /\.gitignore/);
  });
});
