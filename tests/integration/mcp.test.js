'use strict';
/** MCP tools: databases, deployments, file tools and everything else. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  makeProject,
  assertAllowed,
  assertDenied,
  approve,
} = require('../helpers');

describe('MCP tools', () => {
  test('database MCP: reads always, changes only with a plan, destructive needs allow risky step', () => {
    const P = makeProject();
    assertAllowed(P.pre('mcp__postgres__query', { sql: 'SELECT * FROM users' }), 'select while locked');
    assertAllowed(P.pre('mcp__supabase__list_tables', {}), 'list while locked');
    assertDenied(P.pre('mcp__postgres__query', { sql: 'UPDATE users SET a = 1 WHERE id = 1' }), 'update while locked');
    assertDenied(P.pre('mcp__supabase__apply_migration', { query: 'ALTER TABLE x ADD COLUMN y int' }), 'migration while locked');
    assertDenied(P.pre('mcp__supabase__execute_sql', { query: 'INSERT INTO x VALUES (1)' }), 'insert while locked');
    approve(P);
    assertAllowed(P.pre('mcp__postgres__query', { sql: 'UPDATE users SET a = 1 WHERE id = 1' }), 'update while building');
    assertDenied(P.pre('mcp__postgres__query', { sql: 'DROP TABLE users' }), 'drop while building', /destructive/);
    assertDenied(P.pre('mcp__supabase__execute_sql', { query: 'DELETE FROM users' }), 'delete-all while building', /destructive/);
    assertDenied(P.pre('mcp__neon__delete_project', { projectId: 'x' }), 'delete project', /destructive/);
    P.say('allow risky step');
    assertAllowed(P.pre('mcp__postgres__query', { sql: 'DROP TABLE users' }), 'drop with allow risky step');
  });

  test('deployment MCP tools always need approve push', () => {
    const P = makeProject();
    approve(P);
    assertAllowed(P.pre('mcp__vercel__list_deployments', {}));
    assertDenied(P.pre('mcp__vercel__deploy_project', { name: 'x' }), 'deploy', /approve push/);
    assertDenied(P.pre('mcp__cloudflare__workers_put_script', {}), 'cloudflare put', /approve push/);
  });

  test('filesystem MCP tools follow the lock', () => {
    const P = makeProject();
    assertAllowed(P.pre('mcp__filesystem__read_file', { path: 'src/app.js' }));
    assertDenied(P.pre('mcp__filesystem__write_file', { path: 'src/app.js', content: 'x' }), 'fs write while locked');
    assertDenied(P.pre('mcp__desktop-commander__execute_command', { command: 'ls' }), 'exec while locked');
    approve(P);
    assertAllowed(P.pre('mcp__filesystem__write_file', { path: 'src/app.js', content: 'x' }), 'fs write while building');
  });

  test('MCP tools that do not touch code keep normal permission prompts', () => {
    const P = makeProject();
    assert.equal(P.pre('mcp__claude_ai_Gmail__create_draft', { to: 'a' }), null);
    assert.equal(P.pre('mcp__claude_ai_Google_Drive__create_file', { name: 'a' }), null);
  });
});
