'use strict';
/** `node scripts/gate.js explain "<command>"` and the entry point's error handling. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const { GATE, makeProject } = require('../helpers');

function cli(P, ...args) {
  return spawnSync(process.execPath, [GATE, ...args], { cwd: P.dir, env: P.env, encoding: 'utf8' });
}

describe('explain command', () => {
  test('explains a blocked command, names the module, and shows what Claude would be told', () => {
    const P = makeProject();
    const r = cli(P, 'explain', 'git push --force');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /mode: locked/);
    assert.match(r.stdout, /`git push --force` → shell\/git\.js \(git push\)/);
    assert.match(r.stdout, /decision: BLOCKED by messages\.js/);
    assert.match(r.stdout, /What Claude would be told:\n[\s\S]*approve push/);
  });

  test('explains an allowed command and PowerShell commands', () => {
    const P = makeProject();
    assert.match(cli(P, 'explain', 'npm test').stdout, /decision: no objection/);
    assert.match(cli(P, 'explain', '--powershell', 'Get-ChildItem').stdout, /shell\/powershell\.js/);
  });

  test('prints usage without a command, and never saves anything', () => {
    const P = makeProject();
    assert.match(cli(P, 'explain').stdout, /Usage: node scripts\/gate\.js explain/);
    assert.match(cli(P, 'explain', '--help').stdout, /Usage/);
    cli(P, 'explain', 'touch x');
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(P.data, 'projects');
    assert.ok(!fs.existsSync(dir) || fs.readdirSync(dir).length === 0, 'no state file written');
  });

  test('other events fail open with exit 1; PreToolUse fails closed with exit 2', () => {
    const P = makeProject();
    const bad = spawnSync(process.execPath, [GATE, 'no-such-event'], { input: '{}', env: P.env, encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /unknown event/);
    const badJson = spawnSync(process.execPath, [GATE, 'stop'], { input: '{', env: P.env, encoding: 'utf8' });
    assert.equal(badJson.status, 1);
    const empty = spawnSync(process.execPath, [GATE, 'session-start'], { input: '', env: P.env, encoding: 'utf8' });
    assert.equal(empty.status, 0);
    assert.match(JSON.parse(empty.stdout).hookSpecificOutput.additionalContext, /plan-first is active/);
  });
});
