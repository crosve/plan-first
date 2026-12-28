'use strict';
/** Unit tests for scripts/lib/util.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { lib, tmp } = require('../helpers');

const { sha256, realish, isInside, toPosix, normCmd, uniq, partLabel } = lib('util');

describe('util.js', () => {
  test('realish resolves symlinks, even for files that do not exist yet', () => {
    const dir = tmp('pf-util-');
    fs.mkdirSync(path.join(dir, 'real'));
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'));
    assert.equal(realish(path.join(dir, 'link', 'new.txt')), path.join(dir, 'real', 'new.txt'));
    const root = path.parse(path.resolve('/')).root;
    assert.equal(realish(root), root);
  });

  test('isInside is not fooled by similar names or ..', () => {
    assert.ok(isInside('/a/b/c', '/a/b'));
    assert.ok(isInside('/a/b', '/a/b'));
    assert.ok(!isInside('/a/bc', '/a/b'));
    assert.ok(!isInside('/a/b/../c', '/a/b'));
    assert.ok(isInside('/a/b/..foo', '/a/b'), 'a file named ..foo is inside');
  });

  test('small helpers', () => {
    assert.equal(sha256('x').length, 64);
    assert.equal(toPosix(['a', 'b'].join(path.sep)), 'a/b');
    assert.equal(normCmd('  npm   test \n'), 'npm test');
    assert.equal(normCmd(null), '');
    assert.deepEqual(uniq([1, 1, 2]), [1, 2]);
    assert.equal(partLabel({ part: [2, 3] }), ' (part 2 of 3)');
    assert.equal(partLabel(null), '');
  });
});
