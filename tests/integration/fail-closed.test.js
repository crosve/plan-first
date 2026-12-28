'use strict';
/** The lock blocks when it cannot decide: bad input, broken state, unknown tools. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  GATE,
  gate,
  makeProject,
  assertDenied,
} = require('../helpers');

describe('fails closed', () => {
  test('bad hook input makes PreToolUse exit 2 (block)', () => {
    const r = spawnSync(process.execPath, [GATE, 'pre-tool'], { input: 'not json', encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /blocked to be safe/);
  });

  test('a real run prints valid JSON and exits 0', () => {
    const P = makeProject();
    const input = JSON.stringify({ session_id: 's', cwd: P.dir, tool_name: 'Write', tool_input: { file_path: P.abs('src/app.js'), content: 'x' } });
    const r = spawnSync(process.execPath, [GATE, 'pre-tool'], { input, encoding: 'utf8', env: P.env });
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
  });

  test('missing or corrupt state means locked', () => {
    const P = makeProject();
    fs.mkdirSync(path.join(P.data, 'projects'), { recursive: true });
    P.say('hello'); // creates nothing harmful
    for (const f of fs.readdirSync(path.join(P.data, 'projects'))) fs.writeFileSync(path.join(P.data, 'projects', f), '{broken');
    assertDenied(P.writeTool('src/app.js'), 'write with corrupt state');
  });

  test('tools gate.js does not gate are left alone', () => {
    const P = makeProject();
    assert.equal(P.pre('Read', { file_path: P.abs('src/app.js') }), null);
  });
});
