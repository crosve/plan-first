'use strict';
/** Unit tests for scripts/lib/shell/result.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib, blankRes } = require('../../helpers');

const { absorb, worstCat, mergeInto, fileWrites } = lib('shell/result');

describe('shell/result.js', () => {
  test('absorb copies flags from a nested command', () => {
    const res = blankRes();
    absorb(res, { risky: 'x', push: true, dynamic: true, blockedWhy: 'no', protectedCli: true });
    assert.deepEqual([res.risky, res.push, res.dynamic, res.blocked, res.protectedHit], [['x'], true, true, ['no'], true]);
    absorb(res, null);
  });

  test('worstCat ignores destructive parts and counts file writes', () => {
    const r = blankRes();
    r.segments = [{ cat: 'read' }, { cat: 'build', risky: 'rm -r' }, { cat: 'test' }];
    assert.equal(worstCat(r), 'test');
    r.writeTargets = ['out.txt'];
    assert.equal(worstCat(r), 'build');
    r.nested = [{ cat: 'push' }];
    assert.equal(worstCat(r), 'push');
  });

  test('mergeInto combines everything', () => {
    const a = blankRes();
    const b = blankRes();
    Object.assign(b, { risky: ['r'], blocked: ['x'], dynamicWrite: true, push: true, subst: true, parseError: 'oops', writeTargets: ['f'], protectedHit: true, dynamic: true, notes: ['n'], segments: [{ cat: 'build' }] });
    b.ops.add('|');
    mergeInto(a, b);
    assert.deepEqual([a.risky, a.blocked, a.dynamicWrite, a.push, a.subst, a.parseError, a.writeTargets, a.protectedHit, a.dynamic, a.notes, a.nested.length, [...a.ops]], [['r'], ['x'], true, true, true, 'oops', ['f'], true, true, ['n'], 1, ['|']]);
  });

  test('fileWrites skips /dev/null and friends', () => {
    const r = blankRes();
    r.writeTargets = ['/dev/null', '/dev/stderr', '$null', 'NUL', 'out.txt'];
    assert.deepEqual(fileWrites(r), ['out.txt']);
  });
});
