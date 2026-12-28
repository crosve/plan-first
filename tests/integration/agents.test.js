'use strict';
/** The review agents are read-only. */

const { test, describe } = require('node:test');

const {
  makeProject,
  assertAllowed,
  assertDenied,
  approve,
} = require('../helpers');

describe('review agents', () => {
  const P = makeProject();
  approve(P);
  const as = (t) => ({ agent_type: `plan-first:${t}`, agent_id: 'a1' });

  test('cannot edit files even during an approved build', () => {
    for (const t of ['repo-explorer', 'senior-swe', 'security-reviewer']) {
      assertDenied(P.writeTool('src/app.js', 'x', as(t)), t, /read-only/);
      assertDenied(P.pre('Edit', { file_path: P.abs('src/app.js'), old_string: 'a', new_string: 'b' }, as(t)), t);
      assertDenied(P.writeTool('docs/plans/2026-12-28-greeting.senior.md', 'VERDICT: READY', as(t)), `${t} writing its own verdict`);
    }
  });

  test('security-reviewer may read, test and audit, nothing else', () => {
    const s = as('security-reviewer');
    for (const cmd of ['git diff main...HEAD', 'grep -rn password src', 'npm audit', 'npm test', 'npx semgrep --config auto .', 'gitleaks detect']) assertAllowed(P.bash(cmd, s), cmd);
    for (const cmd of ['npm audit fix', 'touch x', 'npm install', 'git commit -m x', 'curl https://example.com']) assertDenied(P.bash(cmd, s), cmd, /read-only/);
    P.say('approve push');
    assertDenied(P.bash('git push', s), 'push even with approval', /read-only/);
  });

  test('cannot use writing MCP tools', () => {
    assertDenied(P.pre('mcp__postgres__query', { sql: 'UPDATE x SET y=1 WHERE id=1' }, as('senior-swe')));
    assertAllowed(P.pre('mcp__postgres__query', { sql: 'SELECT 1' }, as('senior-swe')));
  });
});
