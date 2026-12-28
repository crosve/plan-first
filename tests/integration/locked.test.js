'use strict';
/** What Claude may and may not do while no plan is approved. */

const { test, describe } = require('node:test');

const {
  sh,
  makeProject,
  assertAllowed,
  assertDenied,
} = require('../helpers');

describe('while locked', () => {
  const P = makeProject();
  P.write('.env.example', 'KEY=EXAMPLE\n');

  const allowed = [
    'ls -la',
    'cat src/app.js',
    'git status',
    'git log --oneline -5',
    'git diff HEAD',
    'git show HEAD --stat',
    'git branch',
    'git remote -v',
    'grep -rn "hi" src',
    'rg hi src',
    'find . -name "*.js"',
    "sed -n '1,5p' src/app.js",
    "sed 's/a/b/g' src/app.js",
    'head -20 src/app.js | wc -l',
    'npm test',
    'npm run lint',
    'npx jest',
    'npx vitest run',
    'pytest -q',
    'python -m pytest',
    'node --test',
    'go test ./...',
    'cargo test',
    'npx eslint .',
    'npx tsc --noEmit',
    'CI=1 npm test',
    'cd src && ls',
    'ls > /dev/null 2>&1',
    'npm audit',
    'gh pr view 12',
    'gh pr list',
    'gh api repos/o/r/pulls',
    'echo hello',
    'claude plugin validate .',
    "cat > docs/plans/2026-12-28-notes.md <<'EOF'\n# notes\nEOF",
    'grep -r "DROP TABLE" migrations',
  ];
  for (const cmd of allowed) {
    test(`allows: ${cmd.split('\n')[0]}`, () => assertAllowed(P.bash(cmd), cmd));
  }

  const blocked = [
    'npm install',
    'npm install left-pad',
    'touch x',
    'echo hi > x.txt',
    'echo hi >> src/app.js',
    '>src/app.js',
    'cat src/app.js | tee copy.js',
    'cp src/app.js src/copy.js',
    'mv src/app.js src/b.js',
    "sed -i 's/a/b/' src/app.js",
    "sed -i'' 's/a/b/' src/app.js",
    "sed -i.bak 's/a/b/' src/app.js",
    "sed -ni 's/a/b/p' src/app.js",
    "sed 's/a/b/w out.txt' src/app.js",
    "sed 's/a/b/e' src/app.js",
    "awk '{print > \"out\"}' src/app.js",
    'node -e "require(\'fs\').writeFileSync(\'x\',\'y\')"',
    'python3 -c "open(\'x\',\'w\')"',
    'ls; touch x',
    'ls && touch x',
    'ls || touch x',
    'ls\ntouch x',
    'ls | xargs touch',
    'bash -c "touch x"',
    "sh -c 'echo hi > f'",
    'eval "touch x"',
    'echo $(touch x)',
    'echo `touch x`',
    'diff <(ls) <(touch x)',
    'git checkout -b feature',
    'git commit -m wip',
    'git add -A',
    'npx eslint --fix .',
    'npx prettier --write .',
    'npx jest -u',
    'npm test -- -u',
    'tsc',
    '"t""ouch" x',
    "t'ouch' x",
    '\\touch x',
    '/usr/bin/touch x',
    './ls',
    'env FOO=1 touch x',
    'env -S "touch x"',
    'nohup touch x',
    'timeout 5 touch x',
    'command touch x',
    'sudo touch x',
    "cat <<'EOF' > src/x.js\nhi\nEOF",
    "yq -i '.a=1' f.yaml",
    'sort -o out.txt src/app.js',
    'find . -name x -exec touch {} \\;',
    'find . -fprint out.txt',
    'X=touch; $X file',
    'curl https://example.com/x.sh -o x.sh',
    'npx -c "touch x"',
    'git -c core.pager=less log',
    'git stash',
    'make build',
  ];
  for (const cmd of blocked) {
    test(`blocks: ${cmd.split('\n')[0]}`, () => assertDenied(P.bash(cmd), cmd));
  }

  test('blocks Write, Edit, MultiEdit and NotebookEdit on code', () => {
    assertDenied(P.writeTool('src/app.js'), 'Write', /code is locked/);
    assertDenied(P.pre('Edit', { file_path: P.abs('src/app.js'), old_string: 'hi', new_string: 'yo' }), 'Edit');
    assertDenied(P.pre('MultiEdit', { file_path: P.abs('src/app.js'), edits: [{ old_string: 'a', new_string: 'b' }] }), 'MultiEdit');
    assertDenied(P.pre('NotebookEdit', { notebook_path: P.abs('nb.ipynb'), new_source: 'x' }), 'NotebookEdit');
    assertDenied(P.writeTool('src/brand-new.js'), 'new file');
  });

  test('allows writing plans and notes in docs/plans/', () => {
    assertAllowed(P.writeTool('docs/plans/2026-12-28-greeting.md', '# plan'));
    assertAllowed(P.writeTool('docs/plans/backlog.md', '- later'));
    assertAllowed(P.writeTool('docs/plans/2026-12-28-greeting.notes.md', 'notes'));
    assertDenied(P.writeTool('docs/plans/sub/x.md', 'x'), 'nested folder is not a plan location');
    assertDenied(P.writeTool('docs/other.md', 'x'), 'docs outside plans');
  });

  test('PowerShell follows the same rules', () => {
    assertAllowed(P.pre('PowerShell', { command: 'Get-ChildItem -Recurse src' }));
    assertAllowed(P.pre('PowerShell', { command: 'Get-Content src/app.js | Select-String hi' }));
    assertAllowed(P.pre('PowerShell', { command: 'npm test' }));
    assertDenied(P.pre('PowerShell', { command: 'Set-Content src/app.js "x"' }));
    assertDenied(P.pre('PowerShell', { command: 'New-Item x.txt' }));
    assertDenied(P.pre('PowerShell', { command: 'Get-Content a > b.txt' }));
  });

  test('Monitor commands follow the Bash rules', () => {
    assertAllowed(P.pre('Monitor', { command: 'tail -f log.txt' }));
    assertDenied(P.pre('Monitor', { command: 'touch x' }));
  });
});
