'use strict';
/** Unit tests for scripts/lib/repo.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { lib, makeProject, ctxFor, PLUGIN_ROOT } = require('../helpers');

const { git, gitLines, gitIgnored } = lib('repo');
const paths = lib('paths');

describe('repo.js', () => {
  test('read-only git queries, and quiet failure outside a repo', () => {
    const P = makeProject({ files: { '.gitignore': 'secret.txt\n' } });
    const ctx = ctxFor(P);
    assert.ok(gitLines(ctx, ['ls-files']).includes('src/app.js'));
    assert.ok(gitIgnored(ctx, P.abs('secret.txt')));
    assert.ok(!gitIgnored(ctx, P.abs('src/app.js')));
    const N = makeProject({ git: false });
    assert.equal(git(ctxFor(N), ['status']), null);
    assert.deepEqual(gitLines(ctxFor(N), ['status']), []);
  });
});
