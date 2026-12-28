'use strict';
/** Unit tests for scripts/lib/shell/cli.js (gh, claude, HTTP clients) */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib } = require('../../helpers');

const { classifyGh, ghApiIsRead, classifyClaudeCli, hasWriteMethod, curlLocalRead } = lib('shell/cli');
const sp = (s) => s.split(' ').filter(Boolean);

describe('shell/cli.js', () => {
  test('gh: reading, local, outward and destructive', () => {
    for (const c of ['', '--version', 'status', 'pr view 1', 'pr list', 'pr diff 1', 'pr checks', '-R o/r pr view 1', '--repo=o/r issue list', 'run list', 'api repos/o/r', 'api -X GET repos/o/r', 'auth status', 'search repos x']) {
      assert.equal(classifyGh(sp(c)).cat, 'read', `gh ${c}`);
    }
    for (const c of ['pr checkout 1', 'repo clone o/r', 'auth login', 'alias set x y', 'run download 1']) assert.equal(classifyGh(sp(c)).cat, 'build', `gh ${c}`);
    for (const c of ['pr create', 'pr merge 1', 'issue create', 'release create v1', 'workflow run ci', 'api -X POST x', 'api x -f a=b', 'secret set X', 'some-new-command']) {
      assert.equal(classifyGh(sp(c)).push, true, `gh ${c}`);
    }
    assert.ok(classifyGh(sp('repo delete o/r')).risky);
    assert.ok(classifyGh(sp('release delete v1')).risky);
    assert.equal(classifyGh(['$X', 'create']).push, true, 'subcommand from a variable');
  });

  test('gh api method detection', () => {
    assert.ok(ghApiIsRead(['repos/o/r']));
    assert.ok(ghApiIsRead(['-X', 'GET', 'x', '-f', 'q=1']), 'GET with query fields');
    assert.ok(ghApiIsRead(['--method=HEAD', 'x']));
    assert.ok(!ghApiIsRead(['-XPOST', 'x']));
    assert.ok(!ghApiIsRead(['x', '--raw-field=a=b']));
    assert.ok(!ghApiIsRead(['x', '--input', 'f.json']));
  });

  test('claude CLI: reading is fine, settings and plugins are protected', () => {
    for (const c of ['--version', 'plugin list', 'plugin validate .', 'plugins details x', 'plugin marketplace list', 'mcp list']) assert.equal(classifyClaudeCli(sp(c)).cat, 'read', c);
    for (const c of ['plugin disable x', 'plugin uninstall x', 'config set x', 'mcp add x', 'install', 'update']) assert.ok(classifyClaudeCli(sp(c)).protectedCli, c);
    assert.equal(classifyClaudeCli(['-p', 'hi']).protectedCli, undefined);
  });

  test('HTTP write detection', () => {
    for (const a of ['-X POST u', '--request=DELETE u', '-XPUT u', '-d x u', '-dx u', '--data-raw x u', '--json {} u', '-F f=@x u', '-T f u', '--upload-file f u', '-K cfg u', '--config=cfg u']) {
      assert.ok(hasWriteMethod('curl', sp(a)), `curl ${a}`);
    }
    assert.ok(hasWriteMethod('wget', sp('--method=DELETE u')) && hasWriteMethod('wget', sp('--post-data x u')));
    for (const a of ['POST u', 'delete u', 'u title=x', 'u n:=1', 'u f@file', '-f u x=1']) assert.ok(hasWriteMethod('http', sp(a)), `http ${a}`);
    for (const a of ['u', 'GET u', 'u q==1', 'u Header:value']) assert.ok(!hasWriteMethod('http', sp(a)), `http ${a}`);
    for (const a of ['u', '-X GET u', '-sSL u', '-H a:b u']) assert.ok(!hasWriteMethod('curl', sp(a)), `curl ${a}`);
  });

  test('GET to localhost is read-only; saving output or other hosts is not', () => {
    for (const a of ['-s localhost:3000/health', 'http://127.0.0.1/x', '-fsS http://[::1]:8080/', '0.0.0.0']) assert.ok(curlLocalRead('curl', sp(a)), a);
    for (const a of ['-o out localhost', '-sSo out localhost', '-O localhost/x', 'example.com', '-c jar localhost', '-H a:b localhost', '']) assert.ok(!curlLocalRead('curl', sp(a)), a);
    assert.ok(!curlLocalRead('wget', ['localhost']));
  });
});
