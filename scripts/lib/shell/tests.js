'use strict';
/** Recognises test, lint and audit commands, and refuses the flags that make them write files or run other programs. */

const { ASSIGN_RE, INTERPRETERS, assignName } = require('./vocab');

function hasFixFlag(args) {
  return args.some(
    (a) =>
      a === '--fix' ||
      a.startsWith('--fix=') ||
      a === '--fix-only' ||
      a === '--write' ||
      a.startsWith('--write=') ||
      a === '--apply' ||
      a === '--apply-unsafe' ||
      a.startsWith('--autocorrect') ||
      a.startsWith('--auto-correct') ||
      a.startsWith('--update-snapshot') ||
      a === '--updateSnapshot' ||
      a === '--unsafe-fixes' ||
      a === '--in-place'
  );
}

/** Flags that make a test or lint tool write files or run other programs. */
const OUTPUTISH_RE = /^(-o|--output|--output-file|--outputFile|--out|--out-file|--outfile|--junitxml|--junit-xml|--junit|--basetemp|--html|--log-file|--resultlog|--report-log|--json-report-file|--init|--init-hook|--load-plugins|--rulesdir|--eval|--add-noqa|--auto-gen-config|--update|--doctest-glob|--generateTrace|-exec|-toolexec|-coverprofile|-cpuprofile|-memprofile|-blockprofile|-mutexprofile|-trace|-outputdir|--outputDir|--reporter-options|--cache-location|--cacheLocation|--cache-dir|--cacheDirectory|--snapshot-update)(=|$)/;

/** Test files must be the project's own: not plan docs, not outside the project. */
function unsafeTestArg(a) {
  const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : a;
  return /docs[\\/]+plans/i.test(v) || /^(\/|~|[A-Za-z]:\\)/.test(v) || /(^|[\\/])\.\.([\\/]|$)/.test(v);
}

function scriptNameOk(s) {
  return TEST_SCRIPT_RE.test(s) && !/fix|write|update|snapshot|format(?!:?check)/i.test(s);
}

const TEST_SCRIPT_RE = /^((format|fmt|prettier)[:\-_.]check|test|tests|unit|spec|lint|typecheck|type-check|types|check|tsc|e2e|(test|lint|typecheck|check|e2e|spec|unit)[:\-_.][\w:.\-]+)$/i;

const PM_BUILTINS = new Set(['install', 'i', 'add', 'remove', 'rm', 'uninstall', 'up', 'upgrade', 'update', 'run', 'exec', 'dlx', 'x', 'publish', 'audit', 'why', 'list', 'ls', 'info', 'view', 'init', 'create', 'link', 'unlink', 'pack', 'config', 'set', 'cache', 'outdated', 'import', 'patch', 'rebuild', 'prune', 'dedupe', 'store', 'workspace', 'workspaces', 'global', 'bin', 'node', 'version', 'login', 'logout', 'whoami', 'test', 't', 'start']);

function testLike(name, args) {
  if (hasFixFlag(args) || args.some((a) => OUTPUTISH_RE.test(a) || unsafeTestArg(a))) return false;
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  switch (name) {
    case 'npm':
      if (args.includes('-u')) return false;
      if (['test', 't', 'tst'].includes(p0)) return true;
      return ['run', 'run-script', 'rum', 'urn'].includes(p0) && scriptNameOk(pos[1] || '');
    case 'yarn':
    case 'pnpm':
    case 'bun':
      if (args.includes('-u')) return false;
      if (p0 === 'test' || p0 === 't') return true;
      if (p0 === 'run') return scriptNameOk(pos[1] || '');
      return scriptNameOk(p0);
    case 'node':
      return args.includes('--test') && !args.some((a) => /^(-e|--eval|-p|--print|-r|--require|--import|--loader|--experimental-loader|-i|--interactive|--env-file|-c|--check|--test-reporter-destination)(=|$)/.test(a));
    case 'jest':
    case 'vitest':
      return !args.includes('-u');
    case 'mocha':
    case 'ava':
    case 'tap':
    case 'karma':
    case 'eslint':
    case 'stylelint':
    case 'tslint':
    case 'pytest':
    case 'py.test':
    case 'nose2':
    case 'tox':
    case 'nox':
    case 'flake8':
    case 'pylint':
    case 'mypy':
    case 'pyright':
    case 'rspec':
    case 'phpunit':
    case 'pest':
    case 'phpstan':
    case 'psalm':
    case 'ctest':
    case 'bats':
    case 'shellcheck':
      return true;
    case 'playwright':
      return p0 === 'test';
    case 'cypress':
      return p0 === 'run';
    case 'tsc':
    case 'vue-tsc':
      return args.includes('--noEmit') && !args.some((a) => ['-b', '--build'].includes(a));
    case 'prettier':
      return (args.includes('--check') || args.includes('-c') || args.includes('--list-different') || args.includes('-l')) && !args.includes('-w');
    case 'biome':
      return ['check', 'lint', 'ci', 'format'].includes(p0);
    case 'next':
      return p0 === 'lint';
    case 'react-scripts':
      return p0 === 'test';
    case 'ng':
      return p0 === 'test' || p0 === 'lint';
    case 'nx':
    case 'turbo':
    case 'lerna': {
      const t = ['run', 'run-many'].includes(p0) ? pos[1] : p0;
      return /^(test|lint|typecheck|check)(:|$)/.test(t || '');
    }
    case 'black':
      return args.includes('--check');
    case 'isort':
      return args.includes('--check') || args.includes('--check-only') || args.includes('-c');
    case 'ruff':
      return p0 === 'check' || (p0 === 'format' && args.includes('--check'));
    case 'python':
    case 'python3':
    case 'py': {
      if (args.some((a) => a === '-c' || /^-[a-zA-Z]*c$/.test(a))) return false;
      const mi = args.indexOf('-m');
      if (mi >= 0) {
        const mod = args[mi + 1] || '';
        const rest = args.slice(mi + 2);
        if (['pytest', 'unittest', 'mypy', 'flake8', 'pylint', 'pyright', 'nose2', 'tox'].includes(mod)) return true;
        if (mod === 'black' || mod === 'ruff' || mod === 'isort') return testLike(mod, rest);
        return false;
      }
      return /(^|\/)manage\.py$/.test(p0) && pos[1] === 'test';
    }
    case 'manage.py':
      return p0 === 'test';
    case 'php':
      return (/(^|\/)artisan$/.test(p0) && pos[1] === 'test') || /(^|\/)(phpunit|pest)$/.test(p0);
    case 'artisan':
      return p0 === 'test';
    case 'go':
      return (p0 === 'test' || p0 === 'vet') && !args.includes('-c');
    case 'gofmt':
      return args.includes('-l') && !args.includes('-w');
    case 'golangci-lint':
      return p0 === 'run';
    case 'cargo':
      return ['test', 'clippy', 'check', 'nextest'].includes(p0) || (p0 === 'fmt' && args.includes('--check'));
    case 'make':
    case 'gmake': {
      if (args.some((a) => /^(-f|--file|--makefile|-E|--eval)(=|$)/.test(a) || /^-[a-zA-Z]*f$/.test(a))) return false;
      const targets = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (['-C', '--directory', '-j', '--jobs', '-l', '-o', '-W'].includes(a)) {
          i++;
          continue;
        }
        if (a.startsWith('-')) continue;
        if (ASSIGN_RE.test(a)) {
          if (/^(SHELL|\.SHELLFLAGS|MAKEFLAGS|MAKE|MAKEFILES)$/.test(assignName(a))) return false;
          continue;
        }
        targets.push(a);
      }
      return targets.length > 0 && targets.every((t) => /^(test|tests|check|lint|unit|spec|(test|lint|check)-[\w-]+)$/.test(t));
    }
    case 'mvn':
    case 'mvnw':
      return pos.length > 0 && pos.every((g) => ['test', 'verify', 'validate', 'checkstyle:check', 'spotless:check'].includes(g));
    case 'gradle':
    case 'gradlew':
      return pos.length > 0 && pos.every((t) => /^(:?[\w-]+:)*(test|check|lint|ktlintCheck|detekt|spotlessCheck|testDebugUnitTest)$/.test(t));
    case 'dotnet':
      return p0 === 'test' || (p0 === 'format' && args.includes('--verify-no-changes'));
    case 'swift':
      return p0 === 'test';
    case 'mix':
      return p0 === 'test' || p0 === 'credo' || (p0 === 'format' && args.includes('--check-formatted'));
    case 'flutter':
    case 'dart':
      return p0 === 'test' || p0 === 'analyze';
    case 'deno':
      return ['test', 'lint', 'check'].includes(p0) || (p0 === 'fmt' && args.includes('--check'));
    case 'rubocop':
      return !args.some((a) => ['-a', '-A', '-x', '--auto-gen-config', '--out'].includes(a));
    case 'rake':
      return pos.length > 0 && pos.every((t) => /^(test|spec)(:[\w:]+)?$/.test(t));
    case 'rails':
      return p0 === 'test' || p0 === 'test:system';
    case 'composer':
      return p0 === 'test';
    default:
      return false;
  }
}

const AUDIT_TOOLS = new Set(['pip-audit', 'osv-scanner', 'gitleaks', 'trufflehog', 'bandit', 'brakeman', 'safety', 'trivy', 'grype', 'syft', 'govulncheck', 'semgrep', 'snyk', 'retire', 'audit-ci', 'checkov', 'tfsec', 'hadolint', 'bundler-audit', 'bundle-audit']);

function auditOrInfoLike(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
    if (p0 === 'audit') return !pos.includes('fix') && !args.includes('--fix');
    if (['ls', 'list', 'outdated', 'view', 'info', 'why', 'explain', 'help', 'bin', 'root', 'prefix'].includes(p0)) return true;
    if (p0 === 'config' && ['get', 'list', 'ls'].includes(pos[1])) return true;
    return args.length === 1 && ['--version', '-v'].includes(args[0]);
  }
  if (AUDIT_TOOLS.has(name)) {
    return !args.some((a) => ['--autofix', '--fix', '--update', 'monitor', 'protect', 'wizard'].includes(a));
  }
  if (name === 'cargo') return (p0 === 'audit' && !pos.includes('fix')) || ['tree', 'metadata', '--version'].includes(p0);
  if (name === 'uv') return (p0 === 'pip' && ['list', 'show', 'freeze', 'tree', 'check'].includes(pos[1])) || ['version', 'tree'].includes(p0) || args[0] === '--version';
  if (name === 'poetry') return ['show', 'check', 'about'].includes(p0) || args[0] === '--version' || (p0 === 'env' && ['info', 'list'].includes(pos[1]));
  if (name === 'pipenv') return ['graph'].includes(p0) || ['--version', '--where', '--venv'].includes(args[0]);
  if (name === 'conda') return ['list', 'info'].includes(p0) || args[0] === '--version';
  if (['python', 'python3', 'py'].includes(name)) {
    if (args.some((a) => a === '-c' || /^-[a-zA-Z]*c$/.test(a))) return false;
    const mi = args.indexOf('-m');
    if (mi >= 0 && args[mi + 1] === 'json.tool') return args.slice(mi + 2).filter((a) => !a.startsWith('-')).length <= 1;
    if (mi >= 0 && args[mi + 1] === 'pip') return ['list', 'show', 'freeze', 'check'].includes(args[mi + 2]);
  }
  if (name === 'bundle') return p0 === 'audit' && !pos.includes('update');
  if (name === 'pip' || name === 'pip3') return ['list', 'show', 'freeze', 'check', '--version'].includes(p0 || args[0]);
  if (name === 'go') return ['list', 'version', 'doc'].includes(p0) || (p0 === 'env' && !args.includes('-w') && !args.includes('-u'));
  if (name === 'gem') return ['list', 'info', 'search', 'env'].includes(p0);
  if (INTERPRETERS.has(name) || name === 'java' || name === 'rustc' || name === 'gcc') {
    return args.length === 1 && /^(--version|-v|-V|version|--help)$/.test(args[0]);
  }
  return false;
}

function packageScriptName(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  if (name === 'npm') {
    if (['test', 't', 'tst'].includes(p0)) return 'test';
    if (p0 === 'start') return 'start';
    if (['run', 'run-script', 'rum', 'urn'].includes(p0)) return pos[1] || null;
    return null;
  }
  if (['yarn', 'pnpm', 'bun'].includes(name)) {
    if (p0 === 'run') return pos[1] || null;
    if (p0 === 'test' || p0 === 't') return 'test';
    if (p0 === 'start') return 'start';
    if (p0 && !PM_BUILTINS.has(p0) && name !== 'bun') return p0;
  }
  return null;
}

module.exports = {
  hasFixFlag,
  PM_BUILTINS,
  testLike,
  auditOrInfoLike,
  packageScriptName,
  unsafeTestArg,
  scriptNameOk,
};
