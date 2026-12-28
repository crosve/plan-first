'use strict';
/** Unit tests for scripts/lib/shell/tests.js (recognising test, lint and audit commands) */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib } = require('../../helpers');

const { testLike, auditOrInfoLike, packageScriptName, hasFixFlag, unsafeTestArg, scriptNameOk } = lib('shell/tests');
const t = (s) => {
  const [name, ...args] = s.split(' ');
  return testLike(name, args);
};

describe('shell/tests.js', () => {
  const yes = [
    'npm test', 'npm t', 'npm run test:unit', 'yarn test', 'yarn lint', 'pnpm run typecheck', 'bun test',
    'node --test', 'jest --ci', 'vitest run', 'mocha', 'eslint .', 'tsc --noEmit', 'vue-tsc --noEmit', 'prettier --check .',
    'biome check', 'next lint', 'react-scripts test', 'ng test', 'nx run-many test', 'turbo test', 'black --check .',
    'isort --check-only .', 'ruff check .', 'ruff format --check', 'python -m pytest', 'python3 -m black --check .',
    'python manage.py test', 'manage.py test', 'php artisan test', 'php vendor/bin/phpunit', 'artisan test', 'go test ./...',
    'go vet ./...', 'gofmt -l .', 'golangci-lint run', 'cargo test', 'cargo fmt --check', 'make test', 'make -C sub test',
    'make test VERBOSE=1', 'mvn test', 'gradle check', 'gradlew :app:test', 'dotnet test', 'dotnet format --verify-no-changes',
    'swift test', 'mix test', 'mix format --check-formatted', 'flutter test', 'dart analyze', 'deno test', 'deno fmt --check',
    'rubocop', 'rake spec', 'rails test', 'composer test', 'playwright test', 'cypress run', 'pytest -x -q', 'pytest -p no:cacheprovider',
  ];
  const no = [
    'npm install', 'npm run build', 'npm run lint:fix', 'npm test -- -u', 'yarn lint:fix', 'node index.js', 'node -e x --test',
    'node --require ./x.js --test', 'jest -u', 'vitest --update', 'eslint --fix .', 'eslint -o out.txt .', 'tsc', 'tsc --noEmit --build',
    'tsc --noEmit --init', 'prettier --write .', 'prettier -c -w .', 'black .', 'isort .', 'ruff check --fix', 'ruff check --add-noqa',
    'python -c x -m pytest', 'python -m http.server', 'python app.py', 'go test -c', 'go test -exec x ./...', 'go test -coverprofile=c.out',
    'go build', 'gofmt -w .', 'cargo build', 'make build', 'make --eval=x test', 'make -f other.mk test', 'make SHELL=/tmp/x test', 'make',
    'mvn deploy', 'rubocop -A', 'rubocop -x', 'rake db:drop', 'pytest --junitxml=x.xml', 'pytest --basetemp=src', 'pytest /tmp/x.py',
    'pytest ../other', 'node --test docs/plans/x.md', 'pylint --init-hook=x', 'nx build', 'php artisan migrate', 'unknown-tool',
  ];
  for (const s of yes) test(`test command: ${s}`, () => assert.ok(t(s), s));
  for (const s of no) test(`not a test command: ${s}`, () => assert.ok(!t(s), s));

  test('audit and package information commands are read-only', () => {
    const a = (s) => {
      const [name, ...args] = s.split(' ');
      return auditOrInfoLike(name, args);
    };
    for (const s of ['npm audit', 'npm ls', 'npm --version', 'npm config get registry', 'pnpm why x', 'pip-audit', 'gitleaks detect', 'cargo audit', 'cargo tree', 'bundle audit', 'pip list', 'go list ./...', 'go env GOPATH', 'gem list', 'uv pip list', 'uv --version', 'poetry show', 'poetry env info', 'pipenv graph', 'conda list', 'python -m json.tool x.json', 'python -m pip list', 'node --version', 'semgrep --config auto .']) {
      assert.ok(a(s), s);
    }
    for (const s of ['npm audit fix', 'pip-audit --fix', 'cargo audit fix', 'bundle audit update', 'go env -w X=1', 'snyk monitor', 'semgrep --autofix', 'python -m json.tool a b', 'python -c x -m json.tool', 'node app.js', 'pip install x']) {
      assert.ok(!a(s), s);
    }
  });

  test('which package.json script a command runs', () => {
    const p = (s) => {
      const [name, ...args] = s.split(' ');
      return packageScriptName(name, args);
    };
    assert.equal(p('npm test'), 'test');
    assert.equal(p('npm start'), 'start');
    assert.equal(p('npm run build'), 'build');
    assert.equal(p('yarn lint'), 'lint');
    assert.equal(p('pnpm run e2e'), 'e2e');
    assert.equal(p('yarn install'), null);
    assert.equal(p('bun build'), null);
    assert.equal(p('npm install'), null);
  });

  test('flag and argument checks', () => {
    assert.ok(hasFixFlag(['--fix']) && hasFixFlag(['--write=x']) && hasFixFlag(['--update-snapshot']) && !hasFixFlag(['--ci']));
    assert.ok(unsafeTestArg('docs/plans/x.md') && unsafeTestArg('--config=/tmp/x') && unsafeTestArg('../x') && !unsafeTestArg('./...') && !unsafeTestArg('tests/'));
    assert.ok(scriptNameOk('test:unit') && scriptNameOk('format:check') && !scriptNameOk('lint:fix') && !scriptNameOk('test:update') && !scriptNameOk('build'));
  });
});
