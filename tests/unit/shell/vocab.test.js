'use strict';
/** Unit tests for scripts/lib/shell/vocab.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib } = require('../../helpers');

const { nameOf, safeAssign, assignName, isLongPrefix, ARTIFACT_RE, shellQuote, SINKS, READ_CMDS } = lib('shell/vocab');

describe('shell/vocab.js', () => {
  test('nameOf: base name, lower case, no extension, python versions folded', () => {
    assert.deepEqual(nameOf('/usr/bin/RM'), { name: 'rm', pathy: false });
    assert.deepEqual(nameOf('/opt/homebrew/bin/git'), { name: 'git', pathy: false });
    assert.deepEqual(nameOf('\\rm'), { name: 'rm', pathy: false });
    assert.deepEqual(nameOf('./ls'), { name: 'ls', pathy: true }, 'a project file named like a command');
    assert.deepEqual(nameOf('C:\\tools\\Node.EXE'), { name: 'node', pathy: true });
    assert.equal(nameOf('python3.12').name, 'python3');
    assert.equal(nameOf('pip3.11').name, 'pip3');
  });

  test('safeAssign: only known-harmless variables with plain values', () => {
    for (const ok of ['CI=1', 'NODE_ENV=test', 'TEST_DB=x', 'PAGER=cat', 'LC_ALL=C']) assert.ok(safeAssign(ok), ok);
    for (const bad of ['PATH=/tmp', 'GIT_SSH_COMMAND=x', 'NODE_OPTIONS=--require x', 'PAGER=touch x', 'CI=$(id)', 'FOO=bar']) assert.ok(!safeAssign(bad), bad);
    assert.equal(assignName('PATH+=x'), 'PATH');
  });

  test('isLongPrefix: git-style unique abbreviations of long options', () => {
    assert.ok(isLongPrefix('--har', '--hard'));
    assert.ok(isLongPrefix('--hard=x', '--hard'));
    assert.ok(!isLongPrefix('--h', '--hard'), 'too short to be sure');
    assert.ok(!isLongPrefix('-f', '--force'));
    assert.ok(!isLongPrefix('--follow-tags', '--force'));
  });

  test('ARTIFACT_RE: build output that can be regenerated', () => {
    for (const p of ['dist', './build', 'coverage/', '.next/cache', 'node_modules/.cache', 'target']) assert.ok(ARTIFACT_RE.test(p), p);
    for (const p of ['src', '.', '/', '../dist', 'dist/../src', 'node_modules']) assert.ok(!ARTIFACT_RE.test(p), p);
  });

  test('shellQuote and word lists', () => {
    assert.equal(shellQuote("it's"), `'it'\\''s'`);
    assert.ok(SINKS.has('bash') && SINKS.has('python3') && SINKS.has('iex'));
    assert.ok(READ_CMDS.has('cat') && !READ_CMDS.has('arch'), 'arch runs other commands');
  });
});
