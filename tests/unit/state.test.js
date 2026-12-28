'use strict';
/** Unit tests for scripts/lib/state.js (the signed lock state) */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { lib, makeProject, ctxFor } = require('../helpers');

const { makeCtx, loadState, saveState, nextSeq, markCodeChange, quickFixOk, riskyOk, pushOk, freshState, withStateLock } = lib('state');

describe('state.js', () => {
  test('context: project, data folder, per-project state file, temp folders', () => {
    const P = makeProject();
    const ctx = ctxFor(P, { scratchpad_dir: os.tmpdir(), agent_type: 'x:senior-swe' });
    assert.equal(ctx.projectDir, P.dir);
    assert.equal(ctx.dataDir, P.data);
    assert.ok(ctx.stateFile.startsWith(path.join(P.data, 'projects')));
    assert.notEqual(ctx.stateFile, ctxFor(makeProject()).stateFile, 'each project has its own file');
    assert.equal(ctx.agentType, 'x:senior-swe');
    assert.ok(ctx.tmpDirs.length >= 1);
    const fallback = makeCtx({}, { HOME: os.homedir() }, {});
    assert.match(fallback.dataDir, /plugins[\\/]data[\\/]plan-first$/);
  });

  test('state is signed: it round-trips, and any edit makes it count as missing (locked)', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    const s = freshState(ctx);
    s.approved = { plan: 'docs/plans/x.md' };
    saveState(ctx, s);
    assert.equal(loadState(ctx).approved.plan, 'docs/plans/x.md');
    const raw = JSON.parse(fs.readFileSync(ctx.stateFile, 'utf8'));
    raw.approved.plan = 'docs/plans/other.md';
    fs.writeFileSync(ctx.stateFile, JSON.stringify(raw));
    assert.equal(loadState(ctx).approved, null);
    fs.writeFileSync(ctx.stateFile, '{not json');
    assert.equal(loadState(ctx).approved, null);
  });

  test('a new signing key invalidates old state', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    const s = freshState(ctx);
    s.approved = { plan: 'x' };
    saveState(ctx, s);
    fs.rmSync(path.join(P.data, '.state-key'));
    assert.equal(loadState(ctx).approved, null);
  });

  test('sequence numbers and one-time grants', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    const s = freshState(ctx);
    assert.equal(nextSeq(s), 1);
    markCodeChange(ctx, s);
    assert.equal(s.lastChange.seq, 2);
    assert.ok(!quickFixOk(ctx, s) && !riskyOk(ctx, s) && !pushOk(ctx, s));
    s.quickFix = { sessionId: ctx.sessionId };
    s.risky = { sessionId: ctx.sessionId };
    s.push = { sessionId: ctx.sessionId, changeSeq: 2 };
    assert.ok(quickFixOk(ctx, s) && riskyOk(ctx, s) && pushOk(ctx, s));
    markCodeChange(ctx, s);
    assert.ok(!pushOk(ctx, s), 'a code change cancels approve push');
    s.risky.sessionId = 'other';
    assert.ok(!riskyOk(ctx, s), 'grants belong to one session');
  });

  test('state lock: held during the work, released after, even on errors', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    const lock = `${ctx.stateFile}.lock`;
    assert.equal(withStateLock(ctx, () => fs.existsSync(lock)), true);
    assert.equal(fs.existsSync(lock), false);
    assert.throws(() => withStateLock(ctx, () => {
      throw new Error('boom');
    }), /boom/);
    assert.equal(fs.existsSync(lock), false);
  });

  test('state lock: a lock left by a crashed hook is taken over', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    const lock = `${ctx.stateFile}.lock`;
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, 'crashed');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    const t0 = Date.now();
    assert.equal(withStateLock(ctx, () => 'ran'), 'ran');
    assert.ok(Date.now() - t0 < 2000, 'did not wait for the full timeout');
    assert.equal(fs.existsSync(lock), false);
  });
});
