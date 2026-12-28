'use strict';
/** Classifies git commands: read, local, outward (push) or destructive. */

const fs = require('fs');
const path = require('path');
const { mergeInto, worstCat } = require('./result');
const { KNOWN_GIT, isLongPrefix, shellQuote } = require('./vocab');

// shell/analyze.js requires this module, so load it lazily to avoid a require cycle.
const analyzeShell = (...args) => require('./analyze').analyzeShell(...args);

const GIT_DANGER_ARG_RE = /^--(output|upload-pack|receive-pack|exec|open-files-in-pager|ext-diff|textconv|output-directory)(=|$)/;

const GIT_DANGER_KEY_RE = /^(alias\.|core\.|clean\.|receive\.|push\.|remote\.|url\.|credential\.|include\.|includeif\.|filter\.|diff\.|merge\.|gpg\.|uploadpack\.|transfer\.|protocol\.|sequence\.|sendemail\.|submodule\.|lfs\.|init\.|commit\.|rebase\.|pager\.|interactive\.|browser\.|web\.|instaweb\.|guitool\.|difftool\.|mergetool\.)/i;

function gitPathLike(p, opts) {
  if (opts.cwdMoved && !opts.cwd) return true; // unknown folder: assume it could be a file
  if (['.', './', ':/', ':(top)', '*'].includes(p) || /[*?]/.test(p) || p.startsWith(':(')) return true;
  try {
    return fs.existsSync(path.resolve(opts.cwd || process.cwd(), p));
  } catch (_) {
    return false;
  }
}

function classifyGit(args, opts, depth, res) {
  let i = 0;
  let configOverride = false;
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    if (['-C', '--git-dir', '--work-tree', '--namespace'].includes(a)) i += 2;
    else if (a === '-c' || a === '--config-env' || a === '--exec-path') {
      configOverride = true;
      i += 2;
    } else if (/^-c./.test(a) || a.startsWith('--exec-path=') || a.startsWith('--config-env=')) {
      configOverride = true;
      i++;
    } else i++;
  }
  let sub = args[i] || '';
  if (sub === 'stage') sub = 'add';
  const rest = args.slice(i + 1);
  const out = { cat: 'build', gitSub: sub, gitArgs: rest, rule: `git ${sub || '(no subcommand)'}` };
  const flagHas = (re) => rest.some((a) => /^-[^-]/.test(a) && re.test(a.slice(1)));
  if (/\$|`|…/.test(sub)) return { cat: 'push', push: true, gitSub: sub, gitArgs: rest, dynamic: true };
  // `git -c x=y` can define aliases or run programs; treat it as an outward action.
  if (configOverride) return { cat: 'push', push: true, gitSub: sub, gitArgs: rest };
  const nonflags = rest.filter((a) => !a.startsWith('-'));
  const dangerArg =
    rest.some((a) => GIT_DANGER_ARG_RE.test(a)) ||
    (sub === 'grep' && rest.some((a) => /^-O/.test(a))) ||
    (['ls-remote', 'fetch', 'clone', 'archive'].includes(sub) && rest.some((a) => /^-u/.test(a) || a === '--remote'));
  const readIf = (cond) => ({ ...out, cat: cond && !dangerArg ? 'read' : 'build' });
  const analyzeInner = (text) => {
    if (text) mergeInto(res, analyzeShell(text, opts, depth + 1));
  };
  switch (sub) {
    case '':
      return { cat: 'read' };
    case 'status':
    case 'log':
    case 'show':
    case 'rev-parse':
    case 'ls-files':
    case 'ls-tree':
    case 'blame':
    case 'describe':
    case 'shortlog':
    case 'cat-file':
    case 'check-ignore':
    case 'grep':
    case 'whatchanged':
    case 'name-rev':
    case 'merge-base':
    case 'count-objects':
    case 'for-each-ref':
    case 'show-ref':
    case 'var':
    case 'help':
    case 'version':
    case 'show-branch':
    case 'rev-list':
    case 'check-attr':
    case 'ls-remote':
    case 'range-diff':
    case 'diff':
    case 'fetch':
      return readIf(true);
    case 'branch': {
      const write = ['-d', '-D', '--delete', '-m', '-M', '--move', '-c', '-C', '--copy', '-f', '--force', '-u', '--set-upstream-to', '--unset-upstream', '--edit-description', '-t', '--track'];
      if (rest.includes('-D') || (rest.some((a) => a === '-d' || isLongPrefix(a, '--delete')) && rest.some((a) => a === '-f' || isLongPrefix(a, '--force')))) {
        return { ...out, risky: 'git branch -D deletes a branch even if its work was never merged' };
      }
      const listing = nonflags.length === 0 || rest.some((a) => ['--list', '-l', '--contains', '--merged', '--no-merged', '--points-at'].includes(a));
      return readIf(!rest.some((a) => write.includes(a) || a.startsWith('--set-upstream-to=')) && listing);
    }
    case 'tag': {
      const okFlag = (a) => /^(-l|--list|-n\d*|--sort(=.*)?|--contains|--no-contains|--points-at|--merged|--no-merged|--column(=.*)?|--format(=.*)?|-i|--ignore-case)$/.test(a);
      const listing = rest.includes('-l') || rest.includes('--list') || nonflags.length === 0;
      return readIf(rest.every((a) => !a.startsWith('-') || okFlag(a)) && listing);
    }
    case 'remote':
      return readIf(rest.length === 0 || ['-v', '--verbose', 'get-url', 'show'].includes(rest[0]));
    case 'config': {
      const writeFlags = ['--unset', '--unset-all', '--add', '--replace-all', '--rename-section', '--remove-section', '-e', '--edit'];
      const readFlags = ['--get', '--get-all', '--list', '-l', '--get-regexp', '--show-origin', '--get-urlmatch'];
      let isRead;
      if (['get', 'list'].includes(nonflags[0])) isRead = true;
      else if (['set', 'unset', 'rename-section', 'remove-section', 'edit'].includes(nonflags[0])) isRead = false;
      else isRead = !rest.some((a) => writeFlags.includes(a)) && (rest.some((a) => readFlags.includes(a)) || nonflags.length === 1);
      if (!isRead) {
        const key = (['set', 'unset', 'rename-section', 'remove-section'].includes(nonflags[0]) ? nonflags[1] : nonflags[0]) || '';
        if (GIT_DANGER_KEY_RE.test(key) || nonflags[0] === 'edit' || rest.some((a) => a === '-e' || a === '--edit')) {
          return {
            ...out,
            blockedWhy: `plan-first: changing this git setting (\`${key || 'edit'}\`) could hide pushes, deletions or commands, so it's always blocked. If it's really needed, the user can change it themselves.`,
          };
        }
      }
      return { ...out, cat: isRead ? 'read' : 'build' };
    }
    case 'stash':
      if (['list', 'show'].includes(rest[0])) return readIf(true);
      if (['drop', 'clear'].includes(rest[0])) return { ...out, risky: `git stash ${rest[0]} permanently deletes saved work` };
      return out;
    case 'worktree':
      return readIf(rest[0] === 'list');
    case 'reflog':
      if (!rest.length || rest[0] === 'show') return readIf(true);
      if (['expire', 'delete'].includes(rest[0])) return { ...out, risky: 'git reflog expire/delete removes the history used to recover lost work' };
      return out;
    case 'add':
    case 'commit':
      return { ...out, cat: 'git-local' };
    case 'push': {
      const force = rest.some(
        (a) =>
          isLongPrefix(a, '--force') ||
          a.startsWith('--force-with-lease') ||
          a.startsWith('--force-if-includes') ||
          isLongPrefix(a, '--mirror') ||
          isLongPrefix(a, '--delete') ||
          isLongPrefix(a, '--prune') ||
          (/^-[^-]/.test(a) && /[fd]/.test(a.slice(1))) ||
          (!a.startsWith('-') && (a.startsWith('+') || a.startsWith(':')))
      );
      return { ...out, cat: 'push', push: true, risky: force ? 'a force push (or deleting a remote branch) can overwrite or delete work on the server' : null };
    }
    case 'send-pack':
      return { ...out, cat: 'push', push: true, risky: rest.some((a) => isLongPrefix(a, '--force') || a === '-f') ? 'a force push can overwrite work on the server' : null };
    case 'subtree':
      return rest.includes('push') ? { ...out, cat: 'push', push: true } : out;
    case 'lfs':
      return rest[0] === 'push' ? { ...out, cat: 'push', push: true } : out;
    case 'submodule': {
      const k = rest.indexOf('foreach');
      if (k >= 0) analyzeInner(rest.slice(k + 1).filter((a) => !['--recursive', '-q', '--quiet'].includes(a)).join(' '));
      return out;
    }
    case 'rebase': {
      rest.forEach((a, k) => {
        if ((a === '-x' || a === '--exec') && rest[k + 1]) analyzeInner(rest[k + 1]);
        if (a.startsWith('--exec=')) analyzeInner(a.slice(7));
      });
      return out;
    }
    case 'bisect':
      if (rest[0] === 'run') analyzeInner(rest.slice(1).join(' '));
      return out;
    case 'reset':
      return rest.some((a) => isLongPrefix(a, '--hard') || isLongPrefix(a, '--merge') || isLongPrefix(a, '--keep'))
        ? { ...out, risky: 'git reset --hard throws away uncommitted work' }
        : out;
    case 'clean': {
      const dry = rest.some((a) => a === '-n' || isLongPrefix(a, '--dry-run') || flagHas(/n/));
      const force = rest.some((a) => isLongPrefix(a, '--force')) || flagHas(/f/);
      if (dry && !force) return readIf(true);
      return { ...out, risky: "git clean permanently deletes files git isn't tracking" };
    }
    case 'checkout': {
      const force = rest.some((a) => isLongPrefix(a, '--force') || isLongPrefix(a, '--discard-changes')) || flagHas(/f/);
      const creating = rest.some((a) => ['-b', '-B', '--orphan'].includes(a));
      const dd = rest.indexOf('--');
      const paths = dd >= 0 ? rest.slice(dd + 1) : creating ? [] : nonflags.filter((p) => gitPathLike(p, opts));
      if (force || paths.length) return { ...out, risky: 'this git checkout throws away uncommitted changes' };
      return out;
    }
    case 'switch':
      if (rest.some((a) => isLongPrefix(a, '--discard-changes') || isLongPrefix(a, '--force')) || flagHas(/f/)) {
        return { ...out, risky: 'git switch --discard-changes throws away uncommitted changes' };
      }
      return out;
    case 'restore': {
      const onlyStaged = (rest.includes('--staged') || rest.includes('-S')) && !rest.includes('--worktree') && !rest.includes('-W');
      const paths = [];
      for (let k = 0; k < rest.length; k++) {
        if (['-s', '--source'].includes(rest[k])) {
          k++;
          continue;
        }
        if (!rest[k].startsWith('-')) paths.push(rest[k]);
      }
      if (!onlyStaged && paths.length) return { ...out, risky: 'git restore throws away uncommitted changes' };
      return out;
    }
    case 'filter-branch':
    case 'filter-repo':
      return { ...out, risky: `git ${sub} rewrites the whole history` };
    case 'update-ref':
      return rest.includes('-d') ? { ...out, risky: 'git update-ref -d deletes a branch or tag pointer' } : out;
    case 'gc':
      return rest.some((a) => a.startsWith('--prune')) ? { ...out, risky: 'git gc --prune deletes unreachable work for good' } : out;
    case 'rm':
      if (!rest.includes('--cached') && (flagHas(/r/) || rest.some((a) => isLongPrefix(a, '--recursive')))) return { ...out, risky: 'git rm -r deletes folders' };
      return out;
    case 'send-email':
      return { ...out, cat: 'push', push: true };
    default: {
      if (!KNOWN_GIT.has(sub) && opts.gitAlias) {
        const alias = opts.gitAlias(sub);
        if (alias) {
          const sub2 = alias.startsWith('!')
            ? analyzeShell(alias.slice(1), opts, depth + 1)
            : analyzeShell(`git ${alias} ${rest.map(shellQuote).join(' ')}`, opts, depth + 1);
          mergeInto(res, sub2);
          return { ...out, cat: worstCat(sub2) };
        }
      }
      return out;
    }
  }
}

module.exports = {
  classifyGit,
  gitPathLike,
};
