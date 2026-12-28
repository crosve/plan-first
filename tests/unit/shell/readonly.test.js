'use strict';
/** Unit tests for scripts/lib/shell/readonly.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib, makeProject, ctxFor } = require('../../helpers');

const { readGuard, sedReadOnly, sedScriptSafe, awkReadOnly } = lib('shell/readonly');

describe('shell/readonly.js', () => {
  test('sed is read-only only without in-place editing, script files, or w/e commands', () => {
    for (const a of [['-n', '1,5p', 'f'], ['s/a/b/g', 'f'], ['-e', 's/a/b/', '-e', '/x/d'], ['--expression=s/a/b/'], ['-E', 's/(a)/\\1/2']]) assert.ok(sedReadOnly(a), a.join(' '));
    for (const a of [['-i', 's/a/b/', 'f'], ['-I', '', 's/a/b/', 'f'], ['-ibak', 's/a/b/'], ['-ni', 'p'], ['--in-place', 'x'], ['-f', 'script.sed'], ['s/a/b/w out'], ['s/a/b/e'], ['1r /etc/passwd']]) {
      assert.ok(!sedReadOnly(a), a.join(' '));
    }
    assert.ok(sedScriptSafe('/start/,/end/p') && sedScriptSafe('$d') && sedScriptSafe('') && !sedScriptSafe('s a b '));
  });

  test('awk is read-only only when its program cannot write or run things', () => {
    assert.ok(awkReadOnly(["{print $1}"]));
    assert.ok(awkReadOnly(['-F,', '-v', 'x=1', '{print $2}']));
    for (const p of ['{system("rm x")}', '{print > "out"}', '{print | "sh"}', '{"date" | getline d}', '{print >> "f"}', '{close(x)}', '{print ENVIRON["HOME"]}']) {
      assert.ok(!awkReadOnly([p]), p);
    }
    assert.ok(!awkReadOnly(['-f', 'x.awk']) && !awkReadOnly(['-i', 'inplace', '{}']) && !awkReadOnly([]));
  });

  test('flag-dependent commands', () => {
    const g = (name, ...args) => readGuard(name, args, {});
    assert.ok(g('sort', 'f') && !g('sort', '-o', 'f') && !g('sort', '-uo', 'f') && !g('sort', '--output=f'));
    assert.ok(g('uniq', 'f') && !g('uniq', 'in', 'out') && !g('uniq', '-', 'f'));
    assert.ok(g('xxd', 'f') && !g('xxd', '-r', 'f') && !g('xxd', 'in', 'out'));
    assert.ok(g('rg', 'x') && !g('rg', '--pre', 'sh', 'x') && !g('rg', '--pre=sh'));
    assert.ok(g('fd', 'x') && !g('fd', 'x', '-x', 'rm'));
    assert.ok(g('yq', '.a', 'f') && !g('yq', '-i', '.a=1', 'f') && !g('yq', '-s', '.a') && !g('yq', '--inplace'));
    assert.ok(g('tree') && !g('tree', '-o', 'out'));
    assert.ok(g('date') && !g('date', '-s', 'x'));
    assert.ok(g('hostname') && !g('hostname', 'newname'));
    assert.ok(g('file', 'x') && !g('file', '-C', '-m', 'x'));
    assert.ok(g('man', 'ls') && !g('man', '-P', 'sh', 'ls'));
    assert.ok(g('base64', 'f') && !g('base64', '-o', 'out') && !g('base64', '--output=x'));
    assert.ok(g('export', 'NODE_ENV=test') && g('export', 'CI') && !g('export', 'PATH=/tmp') && !g('export', '-f', 'fn'));
    assert.ok(g('declare', 'x=1') && !g('declare', '-x', 'x=1') && !g('local', 'PATH=/tmp'));
    assert.ok(g('source', '.venv/bin/activate') && g('.', 'venv/bin/activate.fish') && !g('source', 'evil.sh') && !g('source'));
    assert.ok(g('find', '.') && !g('find', '.', '-delete') && !g('find', '.', '-fprint', 'x'));
    assert.ok(g('cat', 'anything'), 'commands with no risky flags');
  });

  test('tee and mkdir only into plan docs or temp folders', () => {
    const P = makeProject();
    const opts = { ctx: ctxFor(P) };
    assert.ok(readGuard('tee', ['docs/plans/2026-01-01-x.md'], opts));
    assert.ok(readGuard('tee', ['-a', '/tmp/log.txt'], opts));
    assert.ok(!readGuard('tee', ['src/app.js'], opts));
    assert.ok(!readGuard('tee', ['docs/plans/$X.md'], opts));
    assert.ok(!readGuard('tee', ['x'], {}), 'no project context: not read-only');
    assert.ok(readGuard('mkdir', ['-p', 'docs/plans'], opts));
    assert.ok(!readGuard('mkdir', ['src/new'], opts));
    assert.ok(!readGuard('mkdir', [], opts));
  });

  test('viewer and helper flags that write files or run programs', () => {
    const g = (name, ...args) => readGuard(name, args, {});
    assert.ok(g('history') && g('history', '10') && !g('history', '-w', 'f') && !g('history', '-c'));
    assert.ok(g('hash') && !g('hash', '-p', '/tmp/x', 'ls'));
    assert.ok(g('less', 'f') && !g('less', '-o', 'f') && !g('less', '-Of') && !g('less', '--log-file=f') && !g('less', '+!cmd', 'f') && !g('more', '-o', 'f'));
    assert.ok(g('sort', 'f') && !g('sort', '--compress-program=sh', 'f'));
    assert.ok(g('rg', 'x') && !g('rg', '--hostname-bin=sh', 'x'));
    assert.ok(g('bat', 'f') && !g('bat', '--pager=sh', 'f') && !g('ag', '--pager', 'sh', 'x') && !g('ack', '--pager=sh', 'x'));
  });

  test('tee and mkdir after a cd: paths are judged from the new folder', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    assert.ok(readGuard('tee', ['../docs/plans/2026-01-01-x.md'], { ctx, cwdMoved: true, cwd: P.abs('src') }));
    assert.ok(!readGuard('tee', ['docs/plans/2026-01-01-x.md'], { ctx, cwdMoved: true, cwd: P.abs('src') }));
    assert.ok(!readGuard('tee', ['x.md'], { ctx, cwdMoved: true, cwd: null }));
    assert.ok(!readGuard('mkdir', ['docs'], { ctx, cwdMoved: true, cwd: null }));
  });
});
