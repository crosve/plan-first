'use strict';
/** Pushes, pull requests, GitHub writes and `approve push`. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  sh,
  makeProject,
  assertAllowed,
  assertDenied,
  approve,
  finishPlan,
} = require('../helpers');

describe('push and GitHub', () => {
  const outward = [
    'git push',
    'git push origin main',
    'git push -u origin feature',
    'git commit -m x && git push',
    'gh pr create --fill',
    'gh pr merge 3',
    'gh pr comment 3 -b hi',
    'gh release create v1',
    'gh repo create demo',
    'gh issue create -t bug',
    'gh workflow run ci',
    'gh api -X POST repos/o/r/issues',
    'gh api repos/o/r/issues -f title=x',
    'gh api --method PATCH repos/o/r',
    'npm publish',
    'vercel --prod',
    'curl -X POST https://api.github.com/repos/o/r/issues -d "{}"',
    'npm run deploy',
    'bash -c "git push"',
    'git -c alias.p=push p',
  ];
  const P = makeProject();
  for (const cmd of outward) {
    test(`blocked while locked: ${cmd}`, () => assertDenied(P.bash(cmd), cmd, /approve push/));
  }

  const Q = makeProject();
  approve(Q);
  for (const cmd of outward) {
    test(`blocked even with an approved plan: ${cmd}`, () => assertDenied(Q.bash(cmd), cmd, /approve push/));
  }

  test('reading GitHub is always fine', () => {
    for (const cmd of ['gh pr list', 'gh pr view 3', 'gh pr diff 3', 'gh issue list', 'gh run list', 'gh api repos/o/r']) assertAllowed(P.bash(cmd), cmd);
  });

  test('git aliases are looked up', () => {
    const R = makeProject();
    sh(R.dir, 'config', 'alias.ship', 'push');
    sh(R.dir, 'config', 'alias.nuke', '!rm -rf src');
    approve(R);
    assertDenied(R.bash('git ship'), 'alias to push', /approve push/);
    assertDenied(R.bash('git nuke'), 'alias to rm -rf', /destructive/);
  });

  test('`approve push` allows exactly one push in this session', () => {
    const R = makeProject();
    approve(R);
    R.say('approve push');
    R.session = 's2';
    assertDenied(R.bash('git push'), 'other session');
    R.session = 's1';
    assertAllowed(R.bash('git push -u origin feature'), 'first push');
    assertDenied(R.bash('gh pr create --fill'), 'second outward action');
  });

  test('a new code change cancels `approve push`', () => {
    const R = makeProject();
    approve(R);
    R.say('approve push');
    R.post('Write', { file_path: R.abs('src/app.js'), content: 'new' });
    assertDenied(R.bash('git push'), 'push after change', /cancelled because code changed/);
  });

  test('running tests, git add and git commit do not cancel `approve push`', () => {
    const R = makeProject();
    approve(R);
    R.say('approve push');
    R.post('Bash', { command: 'npm test' });
    R.post('Bash', { command: 'git add -A' });
    R.post('Bash', { command: 'git commit -m done' });
    assertAllowed(R.bash('git push'));
  });

  test('a force push needs both `approve push` and `allow risky step`', () => {
    const R = makeProject();
    approve(R);
    R.say('approve push');
    for (const cmd of ['git push --force', 'git push -f', 'git push --force-with-lease', 'git push origin +main', 'git push origin --delete old']) {
      assertDenied(R.bash(cmd), cmd, /destructive/);
    }
    R.say('allow risky step');
    assertAllowed(R.bash('git push --force'), 'force push with both');
  });

  test('an approved push still works after the plan has finished and the lock closed', () => {
    const R = makeProject();
    const rel = approve(R);
    assert.match(finishPlan(R, rel).systemMessage, /is finished/);
    assertDenied(R.writeTool('src/app.js'), 'locked again');
    R.say('approve push');
    assertAllowed(R.bash('git push -u origin feature'));
  });

  test('GitHub MCP tools: reading allowed, writing needs approve push', () => {
    const R = makeProject();
    approve(R);
    assertAllowed(R.pre('mcp__github__get_issue', { owner: 'o', repo: 'r', issue_number: 1 }));
    assertAllowed(R.pre('mcp__github__list_pull_requests', { owner: 'o', repo: 'r' }));
    for (const t of ['mcp__github__create_pull_request', 'mcp__github__push_files', 'mcp__github__merge_pull_request', 'mcp__github__create_or_update_file', 'mcp__github__add_issue_comment']) {
      assertDenied(R.pre(t, { owner: 'o', repo: 'r' }), t, /approve push/);
    }
    R.say('approve push');
    assertAllowed(R.pre('mcp__github__create_pull_request', { owner: 'o', repo: 'r' }));
    assertDenied(R.pre('mcp__github__create_pull_request', { owner: 'o', repo: 'r' }), 'second');
  });

  test('CodeHost (GitLab/Bitbucket/Azure comments) needs approve push', () => {
    const R = makeProject();
    assertDenied(R.pre('CodeHost', { action: 'comment' }), 'CodeHost', /approve push/);
  });
});
