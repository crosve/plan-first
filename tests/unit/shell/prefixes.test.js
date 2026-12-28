'use strict';
/** Unit tests for scripts/lib/shell/prefixes.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib, blankRes } = require('../../helpers');

const { stripPrefixes, unwrapRunner, skipRunnerFlags } = lib('shell/prefixes');
const strip = (s) => stripPrefixes(s.split(' '));

describe('shell/prefixes.js: stripPrefixes', () => {
  test('variables in front are removed, and unsafe ones are flagged', () => {
    assert.deepEqual(strip('CI=1 npm test').words, ['npm', 'test']);
    assert.equal(strip('CI=1 npm test').envRisk, false);
    const r = strip('GIT_PAGER=x PATH=/tmp ls');
    assert.deepEqual(r.words, ['ls']);
    assert.equal(r.envRisk, true);
    assert.deepEqual(r.assigned, ['GIT_PAGER', 'PATH']);
  });

  test('env, cross-env and dotenv', () => {
    assert.deepEqual(strip('env -u HOME FOO=1 touch x').words, ['touch', 'x']);
    assert.equal(strip('env FOO=1 touch x').envRisk, true);
    assert.deepEqual(strip('env').words, ['printenv']);
    assert.equal(strip('env -S touch x').inner, 'touch x');
    assert.equal(strip('env -Stouch x').inner, 'touch x');
    assert.deepEqual(strip('cross-env NODE_ENV=test jest').words, ['jest']);
    assert.equal(strip('cross-env-shell echo hi').inner, 'echo hi');
    const d = strip('dotenv -e .env -- jest');
    assert.deepEqual(d.words, ['jest']);
    assert.equal(d.envRisk, true, 'variables loaded from a file are unknown');
    assert.deepEqual(strip('env-cmd -f .env jest').words, ['jest']);
  });

  test('wrappers that just run the next command', () => {
    for (const w of ['nohup', 'command', 'exec', 'time', 'setsid', 'busybox', 'caffeinate -i', 'stdbuf -oL', 'nice -n 5', 'timeout -s KILL 5', 'sudo -u root', 'xargs -I {} -n 1', 'arch -arm64', 'arch -e FOO=1 -x86_64']) {
      assert.deepEqual(strip(`${w} git push`).words, ['git', 'push'], w);
    }
    assert.equal(strip('sudo rm x').sudo, true);
    assert.deepEqual(strip('xargs').words, ['echo'], 'bare xargs runs echo');
    assert.deepEqual(strip('command -v git').words, ['which', 'git']);
    assert.deepEqual(strip('if then do ! ls').words, ['ls'], 'shell keywords');
  });

  test('wrappers that run a command string', () => {
    assert.deepEqual(strip('script -q /dev/null git push').words, ['git', 'push']);
    assert.equal(strip('script -c gitpush log.txt').inner, 'gitpush');
    assert.deepEqual(strip('script log.txt').words, ['script'], 'just records a shell');
    assert.equal(stripPrefixes(['watch', '-n', '1', 'git push']).inner, 'git push');
    assert.equal(stripPrefixes(['flock', '-w', '5', '/tmp/l', '-c', 'git push']).inner, 'git push');
  });
});

describe('shell/prefixes.js: unwrapRunner', () => {
  const un = (s) => {
    const [name, ...args] = s.split(' ');
    const r = unwrapRunner(name, args, false, {}, 0, blankRes());
    return `${r.name}${r.pathy ? ' (untrusted)' : ''}`;
  };
  test('package runners resolve to the tool they run', () => {
    assert.equal(un('npx jest'), 'jest');
    assert.equal(un('npx -y jest@29 --ci'), 'jest');
    assert.equal(un('npm exec vitest'), 'vitest');
    assert.equal(un('pnpm dlx eslint'), 'eslint');
    assert.equal(un('pnpm exec tsc'), 'tsc');
    assert.equal(un('yarn dlx prettier'), 'prettier');
    assert.equal(un('bun x biome'), 'biome');
    assert.equal(un('uv run pytest'), 'pytest');
    assert.equal(un('poetry run pytest'), 'pytest');
    assert.equal(un('bundle exec rspec'), 'rspec');
    assert.equal(un('sail artisan test'), 'artisan');
    assert.equal(un('sail test'), 'artisan');
    assert.equal(un('sail npm test'), 'npm');
    assert.equal(un('npx'), 'npx');
  });

  test('packages that could be anything are not trusted', () => {
    assert.equal(un('npx attacker/jest'), 'attacker/jest (untrusted)');
    assert.equal(un('npx @evil/jest'), '@evil/jest (untrusted)');
    assert.equal(un('npx github:x/y'), 'github:x/y (untrusted)');
    assert.equal(un('npx -p evil eslint'), 'npx-with-package (untrusted)');
    assert.equal(un('npx --package=evil eslint'), 'npx-with-package (untrusted)');
  });

  test('npx -c analyses the command string', () => {
    const res = blankRes();
    unwrapRunner('npx', ['-c', 'git push'], false, {}, 0, res);
    assert.equal(res.push, true);
  });

  test('skipRunnerFlags', () => {
    assert.deepEqual(skipRunnerFlags(['-y', '--', 'jest']), ['jest']);
    assert.deepEqual(skipRunnerFlags(['--with', 'x', 'pytest']), ['pytest']);
  });
});
