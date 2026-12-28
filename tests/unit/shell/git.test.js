'use strict';
/** Unit tests for scripts/lib/shell/git.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib, blankRes, makeProject } = require('../../helpers');

const { classifyGit, gitPathLike } = lib('shell/git');

function g(cmd, opts = {}) {
  const res = blankRes();
  const info = classifyGit(cmd.split(' ').filter(Boolean), opts, 0, res);
  return { ...info, res };
}
const cat = (cmd, opts) => g(cmd, opts).cat;
const risky = (cmd, opts) => !!g(cmd, opts).risky;

describe('shell/git.js', () => {
  test('read-only subcommands', () => {
    for (const c of ['status', 'log --oneline', 'diff HEAD', 'show HEAD', 'blame f', 'fetch', 'branch', 'branch -a', 'branch --list x*', 'tag', 'tag -l v*', 'tag --sort=-creatordate', 'tag -n', 'remote -v', 'remote get-url origin', 'config --get user.name', 'config user.name', 'config get user.name', 'config --list', 'stash list', 'worktree list', 'reflog', 'clean -n', 'ls-remote origin', '']) {
      assert.equal(cat(c), 'read', `git ${c}`);
    }
  });

  test('read-only subcommands with flags that write or run programs are not read-only', () => {
    for (const c of ['log --output=x', 'show --output=x', 'diff --ext-diff', 'grep -Ocmd x', 'grep --open-files-in-pager=x y', 'ls-remote --upload-pack=x .', 'ls-remote -ux .', 'fetch --upload-pack=x', 'branch -m a b', 'branch feature', 'tag v1', 'remote add o u', 'config user.name Ana', 'stash']) {
      assert.notEqual(cat(c), 'read', `git ${c}`);
    }
  });

  test('local changes', () => {
    assert.equal(cat('add .'), 'git-local');
    assert.equal(cat('stage .'), 'git-local', 'stage is add');
    assert.equal(g('stage .').gitSub, 'add');
    assert.equal(cat('commit -m x'), 'git-local');
    for (const c of ['switch main', 'checkout -b x', 'merge main', 'rebase main', 'pull', 'update-index --add x']) assert.equal(cat(c), 'build', `git ${c}`);
  });

  test('outward actions need approve push', () => {
    for (const c of ['push', 'push origin main', 'send-pack origin main', 'subtree push --prefix x o b', 'lfs push origin', 'send-email x.patch', '-c alias.x=push x', '--exec-path=/tmp status', '$CMD']) {
      assert.equal(g(c).push, true, `git ${c}`);
    }
    assert.equal(g('subtree split').push, undefined);
    assert.equal(g('lfs ls-files').push, undefined);
  });

  test('destructive', () => {
    for (const c of ['push --force', 'push -f', 'push --forc', 'push --force-with-lease', 'push origin +main', 'push origin :old', 'push --delete origin x', 'push --mirror', 'send-pack --force o m', 'reset --hard', 'reset --har', 'reset --merge', 'clean -fd', 'clean --forc', 'clean -dx', 'checkout .', 'checkout -- f', 'checkout -qf main', 'checkout --force main', 'switch --discard-changes main', 'switch -f main', 'restore .', 'restore src', 'branch -D x', 'branch --delete --force x', 'stash drop', 'stash clear', 'reflog expire --all', 'filter-branch x', 'filter-repo x', 'update-ref -d refs/heads/x', 'gc --prune=now', 'rm -r src', 'rm --recursive src']) {
      assert.ok(risky(c), `git ${c}`);
    }
    for (const c of ['push', 'reset HEAD~1', 'reset --soft HEAD~1', 'clean -n', 'checkout main', 'checkout -b x', 'switch main', 'restore --staged .', 'rm --cached -r x', 'rm f', 'branch -d merged', 'update-ref refs/x HEAD', 'gc']) {
      assert.ok(!risky(c), `git ${c}`);
    }
  });

  test('checkout of an existing path discards changes', () => {
    const P = makeProject();
    assert.ok(risky('checkout src/app.js', { cwd: P.dir }));
    assert.ok(!risky('checkout main', { cwd: P.dir }));
    assert.ok(gitPathLike('*.js', {}) && gitPathLike(':(glob)x', {}) && !gitPathLike('main', { cwd: P.dir }));
  });

  test('settings that could hide pushes or deletes are always blocked', () => {
    for (const c of ['config alias.p push', 'config set alias.p push', 'config core.hooksPath /tmp', 'config clean.requireForce false', 'config edit', 'config --edit', 'config url.x.insteadOf y']) {
      assert.ok(g(c).blockedWhy, `git ${c}`);
    }
    assert.ok(!g('config user.email a@example.com').blockedWhy);
  });

  test('commands inside submodule foreach, rebase --exec, bisect run and aliases are checked', () => {
    assert.equal(g('submodule foreach --recursive git push').res.push, true);
    assert.equal(g('rebase -x "git push" HEAD~1').res.push, false, 'quoted words arrive already split by the tokenizer');
    assert.equal(g('rebase --exec=gitpush HEAD~1').res.segments.length, 0);
    const r = blankRes();
    classifyGit(['rebase', '-x', 'git push', 'HEAD~1'], {}, 0, r);
    assert.equal(r.push, true);
    const b = blankRes();
    classifyGit(['bisect', 'run', 'rm', '-rf', 'src'], {}, 0, b);
    assert.ok(b.risky.length);
    const aliases = { ship: 'push', nuke: '!rm -rf src' };
    const opts = { gitAlias: (s) => aliases[s] || null };
    assert.equal(g('ship', opts).res.push, true);
    assert.ok(g('nuke', opts).res.risky.length);
    assert.equal(g('unknownsub', opts).cat, 'build');
  });

  test('every result says which rule decided', () => {
    assert.equal(g('push').rule, 'git push');
    assert.equal(g('status').rule, 'git status');
  });
});
