'use strict';
/** Always blocked: secrets, un-ignored .env commits, lock state and settings, outside the project. */

const { test, describe } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  PLUGIN_ROOT,
  gate,
  tmp,
  sh,
  makeProject,
  assertAllowed,
  assertDenied,
  approve,
  fake,
} = require('../helpers');

describe('always blocked', () => {
  test('real keys written into code, plans, commands or MCP calls', () => {
    const P = makeProject();
    approve(P);
    for (const [label, key] of Object.entries(fake)) {
      assertDenied(P.writeTool('src/config.js', `const k = "${key()}";`), `Write ${label}`, /never go into code/);
    }
    assertDenied(P.pre('Edit', { file_path: P.abs('src/app.js'), old_string: 'hi', new_string: fake.stripe() }), 'Edit');
    assertDenied(P.pre('MultiEdit', { file_path: P.abs('src/app.js'), edits: [{ old_string: 'a', new_string: fake.github() }] }), 'MultiEdit');
    assertDenied(P.writeTool('docs/plans/2026-12-28-notes.md', `key ${fake.aws()}`), 'plan doc');
    assertDenied(P.bash(`echo ${fake.github()} > .token`), 'bash');
    assertDenied(P.bash(`export OPENAI_KEY=${fake.anthropic()}`), 'bash export');
    P.say('approve push');
    assertDenied(P.pre('mcp__github__create_or_update_file', { content: `k=${fake.aws()}` }), 'MCP');
  });

  test('obvious placeholders are fine, and real keys may go in a git-ignored .env', () => {
    const P = makeProject({ files: { '.gitignore': '.env\n' } });
    approve(P);
    assertAllowed(P.writeTool('src/config.js', 'const k = "AKIAIOSFODNN7EXAMPLE";'), 'AWS example key');
    assertAllowed(P.writeTool('.env', `AWS_KEY=${fake.aws()}\n`), 'ignored .env');
    assertDenied(P.writeTool('.env.local', `AWS_KEY=${fake.aws()}\n`), 'not-ignored .env.local');
  });

  test('committing a .env file git is not ignoring', () => {
    const P = makeProject();
    approve(P);
    P.write('.env', 'SECRET=1\n');
    assertDenied(P.bash('git add .env'), 'git add .env', /isn't ignoring/);
    assertDenied(P.bash('git add -A'), 'git add -A');
    assertDenied(P.bash('git add .'), 'git add .');
    assertDenied(P.bash('git add . && git commit -m x'), 'chained');
    assertAllowed(P.bash('git add src'), 'unrelated path');
    P.write('.env.example', 'SECRET=EXAMPLE\n');
    assertAllowed(P.bash('git add .env.example'), '.env.example');
    // once ignored, a broad add is fine but forcing it is not
    P.write('.gitignore', '.env\n');
    assertAllowed(P.bash('git add -A'), 'git add -A with .env ignored');
    assertDenied(P.bash('git add -f .env'), 'forced add of ignored .env');
    // already staged (e.g. by a script): the commit itself is blocked
    sh(P.dir, 'add', '-f', '.env');
    assertDenied(P.bash('git commit -m "add config"'), 'commit with staged .env');
  });

  test("changes to the lock's state, the plugin, or Claude's settings", () => {
    const P = makeProject();
    approve(P);
    const stateDir = path.join(P.data, 'projects');
    const stateFile = path.join(stateDir, fs.readdirSync(stateDir)[0]);
    const home = os.homedir();
    for (const f of [stateFile, path.join(P.data, 'anything.json'), path.join(home, '.claude', 'settings.json'), path.join(home, '.claude', 'settings.local.json'), P.abs('.claude/settings.json'), P.abs('.claude/settings.local.json'), path.join(PLUGIN_ROOT, 'scripts', 'gate.js'), path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), path.join(home, '.claude.json')]) {
      assertDenied(P.writeTool(f, '{}'), f, /always blocked/);
    }
    for (const cmd of [`rm ${stateFile}`, `echo {} > ${stateFile}`, 'echo {} > ~/.claude/settings.json', "sed -i '' 's/a/b/' .claude/settings.json", 'cp x $HOME/.claude/settings.local.json', `cp /tmp/x ${PLUGIN_ROOT}/hooks/hooks.json`, 'claude plugin disable plan-first', 'claude plugin uninstall plan-first', 'claude config set disableAllHooks true', 'cd ~/.claude && mv settings.json old.json']) {
      assertDenied(P.bash(cmd), cmd, /always blocked/);
    }
    assertAllowed(P.bash('cat ~/.claude/settings.json'), 'reading settings is fine');
  });

  test('files outside the project cannot be changed (temp folders are fine)', () => {
    const P = makeProject();
    approve(P);
    assertDenied(P.writeTool('/etc/hosts', 'x'), '/etc/hosts', /outside this project/);
    assertDenied(P.writeTool(path.join(os.homedir(), '.zshrc'), 'x'), '~/.zshrc');
    assertAllowed(P.writeTool(path.join(os.tmpdir(), 'scratch.txt'), 'x'), 'temp file');
  });
});
