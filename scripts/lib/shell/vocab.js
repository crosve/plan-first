'use strict';
/** Command names, categories and small word-level helpers used by the shell analyser. */


const CAT_RANK = { read: 0, test: 1, 'git-local': 2, build: 3, push: 4 };

const OUTPUT_REDIRS = new Set(['>', '>>', '>|', '&>', '&>>']);

const SAFE_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', '$null', 'nul']);

const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', 'time', 'in', 'esac', 'coproc']);

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'ash']);

const PS_SHELLS = new Set(['pwsh', 'powershell']);

const INTERPRETERS = new Set(['python', 'python3', 'python2', 'node', 'perl', 'ruby', 'php', 'deno', 'bun', 'lua', 'osascript', 'tclsh', 'R', 'rscript']);

const SINKS = new Set([...SHELLS, ...PS_SHELLS, ...INTERPRETERS, 'iex', 'invoke-expression', 'source', '.', 'eval']);

const DOWNLOADERS = new Set(['curl', 'wget', 'fetch', 'http', 'https', 'xh', 'aria2c', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod']);

const DB_CLIENTS = new Set(['psql', 'pgcli', 'mysql', 'mariadb', 'mycli', 'sqlite3', 'sqlite', 'litecli', 'sqlcmd', 'mongosh', 'mongo', 'redis-cli', 'cockroach', 'clickhouse', 'clickhouse-client', 'duckdb', 'bq', 'snowsql', 'cqlsh', 'turso']);

const READ_CMDS = new Set(
  ('ls ll la cat bat head tail wc pwd echo printf true false which type whereis file stat tree du df date whoami ' +
    'uname printenv cut tr basename dirname realpath readlink jq yq grep egrep fgrep ag ack rg fd fdfind less more ' +
    'column nl od hexdump strings md5 md5sum shasum sha1sum sha256sum sha512sum cksum cmp comm diff cd sleep test [ [[ ' +
    'id hostname locale uptime groups lsof ps pgrep free vm_stat sw_vers nproc getconf seq expr bc rev fold fmt ' +
    'paste join look tac expand unexpand wait jobs hash man help sort uniq xxd sed find env base64 awk gawk mawk nawk ' +
    'export set read local declare typeset unset shift return exit break continue history for select netstat tee ' +
    'mkdir source .').split(' ')
);

/** Commands that only show things; the only ones allowed near Claude's settings or the plugin. */
const PURE_VIEW = new Set(['cat', 'bat', 'head', 'tail', 'less', 'more', 'ls', 'wc', 'stat', 'grep', 'egrep', 'fgrep', 'rg', 'jq', 'diff', 'cmp', 'file', 'md5', 'shasum', 'sha256sum', 'cd', 'pwd', 'echo']);

/** Environment variables that are safe to set in front of a read or test command. */
const SAFE_ENV_RE = /^(CI|NODE_ENV|RAILS_ENV|RACK_ENV|APP_ENV|MIX_ENV|FLASK_ENV|ENVIRONMENT|DEBUG|FORCE_COLOR|NO_COLOR|TZ|LANG|LANGUAGE|LC_[A-Z]+|TERM|COLUMNS|LINES|PORT|HOST|TEST_[A-Z0-9_]*|JEST_[A-Z0-9_]*|VITEST_[A-Z0-9_]*|RUST_BACKTRACE|RUST_LOG|CARGO_TERM_COLOR|LOG_LEVEL|VERBOSE|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|PYTHONHASHSEED|NODE_NO_WARNINGS|PAGER|GIT_PAGER)$/;

/** Variables that change what later commands run, even without `export`. */
const DANGEROUS_ENV_RE = /^(PATH|GIT_\w+|LD_\w+|DYLD_\w+|NODE_OPTIONS|NODE_PATH|PYTHON\w*|LESS\w*|\w*PAGER|EDITOR|VISUAL|BASH_ENV|ENV|IFS|PS4|PROMPT_COMMAND|PERL5\w*|RUBY\w*|BROWSER|SHELLOPTS|BASHOPTS|CDPATH|HOME|ZDOTDIR|npm_config_\w+|NPM_CONFIG_\w+)$/i;

function assignName(word) {
  return word.slice(0, word.indexOf('=')).replace(/\+$/, '');
}

function safeAssign(word) {
  const name = assignName(word);
  const value = word.slice(word.indexOf('=') + 1);
  if (!SAFE_ENV_RE.test(name)) return false;
  if (/PAGER$/.test(name)) return /^(cat|less|more|)$/.test(value);
  return !/\$|`|…/.test(value);
}

/** git accepts unique abbreviations of long options: --har means --hard. */
function isLongPrefix(arg, full, min) {
  const k = String(arg).split('=')[0];
  return k.startsWith('--') && k.length >= (min || 4) && full.startsWith(k);
}

const ARTIFACT_RE = /^(?!.*(^|\/)\.\.(\/|$))(\.\/)?(coverage|dist|build|out|tmp|\.cache|\.next|\.nuxt|\.nyc_output|\.turbo|\.parcel-cache|reports?|test-results|playwright-report|\.pytest_cache|__pycache__|\.mypy_cache|\.ruff_cache|target|node_modules\/\.cache)(\/[\w.*-]*)*\/?$/;

const KNOWN_GIT = new Set(
  ('stage send-pack subtree update-index status log show rev-parse ls-files ls-tree blame describe shortlog cat-file check-ignore grep whatchanged name-rev ' +
    'merge-base count-objects for-each-ref show-ref var help version show-branch rev-list check-attr ls-remote diff ' +
    'branch tag remote config stash worktree reflog add commit push reset clean checkout restore filter-branch ' +
    'filter-repo update-ref gc rm send-email switch merge rebase cherry-pick revert pull fetch init clone mv am apply ' +
    'bisect notes submodule sparse-checkout lfs maintenance range-diff format-patch archive bundle fsck prune repack ' +
    'replace request-pull difftool mergetool').split(' ')
);

function nameOf(word) {
  const raw = String(word || '');
  const stripped = raw.replace(/^\\+/, '');
  const hasSlash = /[\\/]/.test(stripped);
  const pathy = hasSlash && !/^\/(usr\/)?(local\/)?s?bin\//.test(stripped) && !/^\/opt\/homebrew\/bin\//.test(stripped);
  let name = stripped.split(/[\\/]/).pop().toLowerCase();
  name = name.replace(/\.(exe|cmd|bat|ps1)$/, '').replace(/^(python|pip)(\d+)(\.\d+)+$/, '$1$2');
  return { name, pathy };
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

module.exports = {
  CAT_RANK,
  OUTPUT_REDIRS,
  SAFE_TARGETS,
  ASSIGN_RE,
  SHELL_KEYWORDS,
  SHELLS,
  PS_SHELLS,
  INTERPRETERS,
  SINKS,
  DOWNLOADERS,
  DB_CLIENTS,
  READ_CMDS,
  PURE_VIEW,
  SAFE_ENV_RE,
  DANGEROUS_ENV_RE,
  assignName,
  safeAssign,
  isLongPrefix,
  ARTIFACT_RE,
  KNOWN_GIT,
  nameOf,
  shellQuote,
};
