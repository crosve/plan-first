'use strict';
/** Command parsing details checked end to end. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const {
  gate,
  makeProject,
  assertAllowed,
  assertDenied,
  approve,
} = require('../helpers');

describe('parser', () => {
  test('tokenizer handles quotes, escapes, operators, substitutions and here-docs', () => {
    const t = gate.tokenize("a 'b c' \"d $(e f)\" g\\ h | i && j || k; l & m 2>&1 > out <<EOF\nbody\nEOF\nn", false);
    assert.deepEqual(t.segments[0].words, ['a', 'b c', 'd $(…)', 'g h']);
    assert.deepEqual(t.substs, ['e f']);
    assert.deepEqual([...t.ops].sort(), ['&', '&&', ';', '|', '||'].sort());
    const m = t.segments.find((s) => s.words[0] === 'm');
    assert.deepEqual(m.redirects.map((r) => r.op), ['>&', '>', '<<']);
    assert.deepEqual(m.heredocs, ['body']);
    assert.deepEqual(t.segments[t.segments.length - 1].words, ['n']);
  });

  test("Claude's usual commit with a here-doc message works during a build", () => {
    const P = makeProject();
    approve(P);
    const cmd = `git commit -m "$(cat <<'EOF'\nAdd greeting (don't panic)\n\nIt's \"friendly\".\nEOF\n)"`;
    assertAllowed(P.bash(cmd), 'heredoc commit');
    assertDenied(P.bash(`git commit -m "$(cat <<'EOF'\nmsg\nEOF\n)" && git push`), 'heredoc commit then push', /approve push/);
  });

  test('package scripts are checked for pushes, but routine clean-up in a test script is fine', () => {
    const P = makeProject({ files: { 'package.json': JSON.stringify({ scripts: { test: 'rm -rf coverage && node --test', release: 'npm publish' } }) } });
    assertAllowed(P.bash('npm test'), 'test script that cleans up');
    assertDenied(P.bash('npm run release'), 'script that publishes', /approve push/);
  });

  test('a symlink in docs/plans/ cannot be used to edit code while locked', () => {
    const P = makeProject();
    fs.mkdirSync(P.abs('docs/plans'), { recursive: true });
    fs.symlinkSync(P.abs('src/app.js'), P.abs('docs/plans/2026-12-28-sneaky.md'));
    assertDenied(P.writeTool('docs/plans/2026-12-28-sneaky.md', 'pwned'), 'write through symlink');
    assertDenied(P.bash('echo pwned > docs/plans/2026-12-28-sneaky.md'), 'redirect through symlink');
  });

  test('unclosed quotes are refused rather than guessed', () => {
    const P = makeProject();
    approve(P);
    assertDenied(P.bash('echo "unfinished'), 'unclosed quote', /couldn't check/);
  });

  test('destructive SQL detection', () => {
    assert.ok(gate.destructiveSql('drop table users'));
    assert.ok(gate.destructiveSql('DELETE FROM users;'));
    assert.ok(!gate.destructiveSql('DELETE FROM users WHERE id = 1'));
    assert.ok(gate.destructiveSql('UPDATE users SET a = 1'));
    assert.ok(!gate.destructiveSql('UPDATE users SET a = 1 WHERE id = 2'));
  });

  test('verdict parsing takes the last verdict line', () => {
    assert.equal(gate.lastVerdict('VERDICT: NOT READY\n...\nVERDICT: READY'), 'READY');
    assert.equal(gate.lastVerdict('VERDICT: READY\nlater\n**VERDICT: NOT READY**'), 'NOT READY');
    assert.equal(gate.lastVerdict('the verdict is ready'), null);
  });
});
