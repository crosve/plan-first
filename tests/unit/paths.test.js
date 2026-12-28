'use strict';
/** Unit tests for scripts/lib/paths.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { lib, makeProject, ctxFor, PLUGIN_ROOT } = require('../helpers');

const { git, gitLines, gitIgnored } = lib('repo');
const paths = lib('paths');

describe('paths.js', () => {
  const P = makeProject();
  const ctx = ctxFor(P);

  test('.env files (but not examples)', () => {
    for (const f of ['.env', 'app/.env.local', '.env.production', '.envrc']) assert.ok(paths.isEnvFile(f), f);
    for (const f of ['.env.example', '.env.sample', '.env.template', 'env.js', 'src/environment.ts']) assert.ok(!paths.isEnvFile(f), f);
  });

  test('protected paths: lock state, plugin, Claude settings', () => {
    const home = ctx.home;
    for (const f of [path.join(P.data, 'x'), path.join(home, '.claude', 'plugins', 'cache', 'x'), path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), path.join(home, '.claude', 'settings.json'), P.abs('.claude/settings.local.json'), path.join(home, '.claude.json'), '/etc/claude-code/managed-settings.json', '/Library/Application Support/ClaudeCode/x']) {
      assert.ok(paths.isProtectedPath(ctx, f), f);
    }
    for (const f of [P.abs('src/app.js'), P.abs('.claude/agents/x.md'), path.join(home, 'notes.txt')]) assert.ok(!paths.isProtectedPath(ctx, f), f);
  });

  test('mentions of the data folder or settings inside commands', () => {
    assert.ok(paths.mentionsDataDir(ctx, `cat ${P.data}/x`));
    assert.ok(paths.mentionsDataDir(ctx, 'ls ~/.claude/plugins/data'));
    assert.ok(paths.mentionsDataDir(ctx, 'echo $CLAUDE_PLUGIN_DATA'));
    assert.ok(!paths.mentionsDataDir(ctx, 'ls src'));
    for (const c of ['cat ~/.claude/settings.json', 'cat $HOME/.claude.json', `ls ${PLUGIN_ROOT}`, 'grep disableAllHooks x', 'cd .claude && cat settings.json', 'cp x .claude/*']) assert.ok(paths.mentionsSettings(ctx, c), c);
    for (const c of ['ls .claude/agents', 'cat README.md']) assert.ok(!paths.mentionsSettings(ctx, c), c);
  });

  test('quick fix limits', () => {
    for (const [f, why] of [['src/auth/login.js', /logins/], ['lib/payments/x.ts', /payments/], ['db/schema.rb', /database/], ['config/secrets.yml', /secrets/], ['package.json', /packages/], ['Dockerfile', /deployment/], ['.github/workflows/ci.yml', /deployment/], ['infra/main.tf', /deployment/]]) {
      assert.match(paths.quickFixBlockedReason(f) || '', why, f);
    }
    assert.equal(paths.quickFixBlockedReason('src/components/Button.jsx'), null);
  });

  test('targets: plan docs, plan folder, temp, inside the project', () => {
    assert.ok(paths.isPlanDocTarget(ctx, 'docs/plans/2026-01-01-x.md'));
    assert.ok(!paths.isPlanDocTarget(ctx, 'docs/plans/../../src/app.md'));
    assert.ok(!paths.isPlanDocTarget(ctx, 'docs/plans/sub/x.md'));
    assert.ok(paths.isPlanDirTarget(ctx, 'docs') && paths.isPlanDirTarget(ctx, 'docs/plans') && !paths.isPlanDirTarget(ctx, 'src'));
    assert.ok(paths.isTmpTarget(ctx, path.join(os.tmpdir(), 'x.log')));
    assert.ok(!paths.isTmpTarget(ctx, P.abs('x.log')), 'the project itself may live in a temp folder');
    assert.ok(!paths.isTmpTarget(ctx, path.join(P.data, 'x')), 'the data folder is never a temp target');
    assert.equal(paths.relInProject(ctx, P.abs('src/app.js')), 'src/app.js');
    assert.equal(paths.relInProject(ctx, '/etc/hosts'), null);
  });
});
