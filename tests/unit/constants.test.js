'use strict';
/** Unit tests for scripts/lib/constants.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib } = require('../helpers');

const C = lib('constants');

describe('constants.js', () => {
  test('the five phrases and the required plan sections', () => {
    assert.deepEqual(Object.keys(C.PHRASES).sort(), ['allow risky step', 'approve plan', 'approve push', 'cancel plan', 'quick fix']);
    assert.equal(C.REQUIRED_SECTIONS.length, 13);
    assert.ok(C.REQUIRED_SECTIONS.includes('Size and parts'));
    assert.equal(C.QUICK_FIX_MAX_FILES, 3);
    assert.ok(C.PLAN_NAME_RE.test('2026-01-01-x.md') && C.SIDECAR_RE.test('a.senior.md') && C.PLAN_DOC_RE.test('docs/plans/x.md'));
  });
});
