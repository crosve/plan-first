'use strict';
/** Hooks that run at the same time (parallel tool calls) must not lose each other's updates. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const { GATE, makeProject } = require('../helpers');

function hook(P, event, input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [GATE, event], { env: P.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify({ session_id: P.session, cwd: P.dir, ...input }));
  });
}

describe('concurrent hooks', () => {
  test('24 code changes recorded at the same moment are all counted', async () => {
    const P = makeProject();
    const N = 24;
    const results = await Promise.all(
      Array.from({ length: N }, (_, i) => hook(P, 'post-tool', { tool_name: 'Write', tool_input: { file_path: P.abs(`src/f${i}.js`), content: 'x' }, tool_response: {} }))
    );
    assert.ok(results.every((r) => r.code === 0), 'every hook succeeded');
    assert.equal(P.state().lastChange.seq, N, 'no update was lost');
  });

  test('quick-fix file counting is not fooled by parallel edits', async () => {
    const P = makeProject({ files: { 'src/a.js': '1', 'src/b.js': '2', 'src/c.js': '3', 'src/d.js': '4', 'src/e.js': '5', 'src/f.js': '6' } });
    P.say('quick fix');
    const results = await Promise.all(
      ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => hook(P, 'pre-tool', { tool_name: 'Write', tool_input: { file_path: P.abs(`src/${n}.js`), content: 'x' } }))
    );
    const allowed = results.filter((r) => !/"deny"/.test(r.out)).length;
    assert.equal(allowed, 3, 'exactly 3 files allowed, even when asked all at once');
    assert.equal(P.state().quickFix.files.length, 3);
  });
});
