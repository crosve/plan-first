'use strict';
/** Unit tests for scripts/lib/shell/options.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { lib, makeProject, ctxFor, sh } = require('../../helpers');

const { shellOpts } = lib('shell/options');

describe('shell/options.js', () => {
  test('git aliases are read from the project', () => {
    const P = makeProject();
    sh(P.dir, 'config', 'alias.ship', 'push');
    const o = shellOpts(ctxFor(P), false);
    assert.equal(o.gitAlias('ship'), 'push');
    assert.equal(o.gitAlias('nothing'), null);
    assert.equal(o.ps, false);
    assert.equal(o.cwd, P.dir);
  });

  test('package.json scripts are read once, and a missing or broken file means none', () => {
    const P = makeProject();
    const o = shellOpts(ctxFor(P), true);
    assert.equal(o.pkgScripts().test, 'node --test');
    fs.writeFileSync(P.abs('package.json'), '{ broken');
    assert.equal(o.pkgScripts().test, 'node --test', 'cached');
    assert.deepEqual(shellOpts(ctxFor(P), false).pkgScripts(), {});
  });

  test('package.json scripts are read from the folder a command runs in', () => {
    const P = makeProject({ files: { 'api/package.json': JSON.stringify({ scripts: { test: 'jest' } }) } });
    const o = shellOpts(ctxFor(P), false);
    assert.equal(o.pkgScripts().test, 'node --test');
    assert.equal(o.pkgScripts(P.abs('api')).test, 'jest');
    assert.deepEqual(o.pkgScripts(P.abs('nowhere')), {});
  });
});
