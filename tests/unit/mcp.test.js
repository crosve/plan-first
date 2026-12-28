'use strict';
/** Unit tests for scripts/lib/mcp.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib } = require('../helpers');

const { classifyMcp, collectStrings } = lib('mcp');
const m = (tool, input = {}) => {
  const r = classifyMcp(tool, input);
  return `${r.kind} ${r.read ? 'read' : 'write'}${r.risky ? ' risky' : ''}`;
};

describe('mcp.js', () => {
  const cases = [
    ['mcp__github__get_issue', {}, 'codehost read'],
    ['mcp__github__create_pull_request', {}, 'codehost write'],
    ['mcp__gh__merge_pull_request', {}, 'codehost write'],
    ['mcp__gitlab__list_merge_requests', {}, 'codehost read'],
    ['mcp__github__delete_repository', {}, 'codehost write risky'],
    ['mcp__postgres__query', { sql: 'SELECT 1' }, 'db read'],
    ['mcp__postgres__query', { sql: 'UPDATE x SET a=1 WHERE id=1' }, 'db write'],
    ['mcp__postgres__query', { sql: 'DROP TABLE x' }, 'db write risky'],
    ['mcp__supabase__execute_sql', { query: 'SELECT 1' }, 'db read'],
    ['mcp__supabase__apply_migration', { query: 'ALTER TABLE x ADD y int' }, 'db write'],
    ['mcp__neon__delete_project', {}, 'db write risky'],
    ['mcp__redis__flush_all', {}, 'db write'],
    ['mcp__vercel__list_deployments', {}, 'deploy read'],
    ['mcp__vercel__deploy_project', {}, 'deploy write'],
    ['mcp__cloudflare__delete_worker', {}, 'deploy write'],
    ['mcp__fly__destroy_app', {}, 'deploy write risky'],
    ['mcp__filesystem__read_file', {}, 'files read'],
    ['mcp__filesystem__write_file', {}, 'files write'],
    ['mcp__serena__find_symbol', {}, 'files read'],
    ['mcp__serena__replace_symbol_body', {}, 'files write'],
    ['mcp__jetbrains__execute_terminal_command', {}, 'files write'],
    ['mcp__claude_ai_Gmail__send_message', {}, 'other write'],
    ['mcp__claude_ai_Google_Drive__create_file', {}, 'other write'],
    ['mcp__claude_ai_Gmail__search_threads', {}, 'other read'],
    ['mcp__easel__chart', {}, 'other write'],
    ['mcp__weird', {}, 'files write'],
    ['mcp__github__get_commit', {}, 'codehost read'],
    ['mcp__github__list_commits', {}, 'codehost read'],
    ['mcp__github__get_workflow_run', {}, 'codehost read'],
    ['mcp__github__get_pull_request_reviews', {}, 'codehost read'],
    ['mcp__github__list_and_delete_branches', {}, 'codehost write'],
    ['mcp__github__merge_pull_request', {}, 'codehost write'],
    ['mcp__github__add_issue_comment', {}, 'codehost write'],
  ];
  for (const [tool, input, want] of cases) test(`${tool} ${JSON.stringify(input)} → ${want}`, () => assert.equal(m(tool, input), want));

  test('get_or_create and similar mixed names count as writes', () => {
    assert.equal(m('mcp__notion__get_or_create_page'), 'other write');
  });

  test('collectStrings walks nested input with limits', () => {
    assert.deepEqual(collectStrings({ a: 'x', b: ['y', { c: 'z' }], d: 1 }), ['x', 'y', 'z']);
    let deep = 'bottom';
    for (let i = 0; i < 10; i++) deep = { deep };
    assert.deepEqual(collectStrings(deep), []);
  });
});
