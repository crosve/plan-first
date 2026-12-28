'use strict';
/** Unit tests for scripts/lib/explain.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib, makeProject, ctxFor, gate } = require('../helpers');

const msg = lib('messages');
const { shellLines, modeLine } = lib('explain');
const { analyzeShell } = lib('shell/analyze');
const { freshState, markCodeChange } = lib('state');

describe('explain.js', () => {
  test('one line per part, with module, rule, category and notes', () => {
    const lines = shellLines(analyzeShell('npx jest && git push --force > /dev/null'));
    assert.match(lines[0], /`npx jest` → shell\/tests\.js \(known test or lint command\): runs tests or lint/);
    assert.match(lines[1], /shell\/prefixes\.js: runs `jest` via `npx`/);
    assert.match(lines[2], /`git push --force >\/dev\/null` → shell\/git\.js \(git push\): outward .*destructive/);
    assert.ok(lines.some((l) => /needs: `approve push`/.test(l)));
    assert.ok(lines.some((l) => /needs: `allow risky step`/.test(l)));
  });

  test('mode line', () => {
    assert.equal(modeLine({ building: false, quick: true, agent: true }, null), 'mode: a read-only review agent, locked, quick fix active');
    assert.equal(modeLine({}, { plan: 'docs/plans/x.md' }), 'mode: building docs/plans/x.md');
  });

  test('gate.explain dry-runs a decision without saving anything', () => {
    const P = makeProject();
    P.say('quick fix');
    const input = { session_id: P.session, cwd: P.dir, tool_name: 'Write', tool_input: { file_path: P.abs('src/app.js'), content: 'x' } };
    const ex = gate.explain(input, P.env);
    assert.equal(ex.decision, 'allow');
    assert.match(ex.text, /quick fix active/);
    assert.deepEqual(P.state().quickFix.files, [], 'explain did not use up a quick-fix file');
    const mcp = gate.explain({ ...input, tool_name: 'mcp__postgres__query', tool_input: { sql: 'DROP TABLE x' } }, P.env);
    assert.match(mcp.text, /mcp\.js: mcp__postgres__query → server "postgres", kind db, write; destructive/);
    assert.equal(mcp.decision, 'deny');
  });

  test('every denial names a module (none fall back to "unknown")', () => {
    const P = makeProject();
    const tries = [
      ['Bash', { command: 'touch x' }],
      ['Bash', { command: 'git push' }],
      ['Bash', { command: 'echo "x' }],
      ['Bash', { command: `cat ${P.data}/x` }],
      ['Bash', { command: 'claude plugin disable x' }],
      ['Bash', { command: 'cp a ~/.claude/settings.json' }],
      ['Bash', { command: '$X' }],
      ['Bash', { command: 'echo > $X' }],
      ['Bash', { command: 'git config alias.p push' }],
      ['Bash', { command: `echo ${'AKIA' + 'QWERTYUIOPASDFGH'}` }],
      ['Write', { file_path: P.abs('src/app.js'), content: 'x' }],
      ['Write', { file_path: '/etc/hosts', content: 'x' }],
      ['Write', { file_path: P.abs('.claude/settings.json'), content: 'x' }],
      ['Write', {}],
      ['Read', { file_path: `${P.data}/x` }],
      ['mcp__filesystem__write_file', { path: 'x' }],
      ['mcp__github__create_pull_request', {}],
      ['CodeHost', {}],
    ];
    for (const [tool, ti] of tries) {
      const ex = gate.explain({ session_id: P.session, cwd: P.dir, tool_name: tool, tool_input: ti }, P.env);
      assert.equal(ex.decision, 'deny', `${tool} ${JSON.stringify(ti)}`);
      assert.notEqual(ex.by, 'unknown', `${tool} ${JSON.stringify(ti)}`);
      assert.match(ex.text, /decision: BLOCKED by /);
    }
    for (const t of ['repo-explorer', 'senior-swe']) {
      const ex = gate.explain({ session_id: P.session, cwd: P.dir, tool_name: 'Agent', agent_type: `plan-first:${t}`, tool_input: {} }, P.env);
      assert.match(ex.by, /events\/pre-tool\.js/);
    }
  });
});
