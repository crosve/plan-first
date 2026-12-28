'use strict';
/** `quick fix`: up to 3 existing, non-sensitive files in one session. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  makeProject,
  assertAllowed,
  assertDenied,
  approve,
} = require('../helpers');

describe('quick fix', () => {
  test('allows up to 3 existing files in this session only', () => {
    const P = makeProject();
    assert.match(P.say('quick fix').systemMessage, /Quick fix allowed/);
    assertAllowed(P.writeTool('src/app.js'));
    assertAllowed(P.writeTool('src/util.js'));
    assertAllowed(P.writeTool('src/app.js'), 'same file again');
    assertAllowed(P.writeTool('src/extra.js'));
    assertDenied(P.writeTool('src/more.js'), '4th file', /up to 3 files/);
    P.session = 's2';
    assertDenied(P.writeTool('src/app.js'), 'other session');
  });

  test('refuses new files and sensitive files', () => {
    const P = makeProject({ files: { 'prisma/schema.prisma': 'x', 'Dockerfile': 'FROM x', '.github/workflows/ci.yml': 'x', 'src/payments/charge.js': 'x' } });
    P.say('quick fix');
    assertDenied(P.writeTool('src/new.js'), 'new file', /already exist/);
    assertDenied(P.writeTool('package.json'), 'package.json', /packages/);
    assertDenied(P.writeTool('src/auth/login.js'), 'login', /logins/);
    assertDenied(P.writeTool('src/payments/charge.js'), 'payments', /payments/);
    assertDenied(P.writeTool('prisma/schema.prisma'), 'schema', /database/);
    assertDenied(P.writeTool('Dockerfile'), 'Dockerfile', /deployment/);
    assertDenied(P.writeTool('.github/workflows/ci.yml'), 'workflow', /deployment/);
  });

  test('shell stays locked except git add/commit', () => {
    const P = makeProject();
    P.say('quick fix');
    assertDenied(P.bash('touch x'));
    assertDenied(P.bash('npm install x'));
    assertAllowed(P.bash('git add src/app.js'));
    assertAllowed(P.bash('git commit -m "fix typo"'));
    assertDenied(P.bash('git push'), 'push still needs approve push');
  });
});
