'use strict';
/** The plugin's own files: hooks wiring, manifests, agents, skills and the plan template. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  PLUGIN_ROOT,
  gate,
} = require('../helpers');

describe('plugin wiring', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;

  test('every required hook event is wired to gate.js with node (no shell)', () => {
    for (const ev of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStop', 'Stop']) {
      assert.ok(hooks[ev], `${ev} missing`);
      for (const group of hooks[ev]) {
        for (const h of group.hooks) {
          assert.equal(h.type, 'command');
          assert.equal(h.command, 'node');
          assert.equal(h.args[0], '${CLAUDE_PLUGIN_ROOT}/scripts/gate.js');
        }
      }
    }
  });

  test('PreToolUse blocks if the hook fails, times out or node is missing', () => {
    for (const group of hooks.PreToolUse) for (const h of group.hooks) assert.equal(h.onFailure, 'block');
  });

  test('PreToolUse matcher covers every tool that can change things', () => {
    const re = new RegExp(hooks.PreToolUse[0].matcher);
    for (const t of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'Monitor', 'CodeHost', 'Read', 'Glob', 'Grep', 'Agent', 'Task', 'Workflow', 'Artifact', 'mcp__github__create_pull_request', 'mcp__postgres__query']) {
      assert.ok(re.test(t), `${t} not matched`);
    }
    for (const t of ['WebFetch', 'WebSearch', 'AskUserQuestion', 'TaskList']) assert.ok(!re.test(t), `${t} should not need the gate`);
  });

  test('test passes are recorded on PostToolUse (success only) and failures on PostToolUseFailure', () => {
    const re = new RegExp(hooks.PostToolUse[0].matcher);
    assert.ok(re.test('Bash') && re.test('Write') && re.test('Agent') && re.test('Artifact'));
    assert.ok(new RegExp(hooks.PostToolUseFailure[0].matcher).test('Bash'));
  });

  test('plugin.json and marketplace.json', () => {
    const pj = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
    const mj = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'marketplace.json'), 'utf8'));
    assert.equal(pj.name, 'plan-first');
    assert.equal(pj.version, '0.4.0');
    assert.equal(mj.plugins[0].version, pj.version, 'marketplace and plugin versions match');
    assert.equal(mj.plugins[0].name, 'plan-first');
    assert.equal(mj.plugins[0].source, './');
  });

  test('agents have no file-editing tools and only security-reviewer has Bash', () => {
    for (const name of ['repo-explorer', 'senior-swe', 'security-reviewer']) {
      const text = fs.readFileSync(path.join(PLUGIN_ROOT, 'agents', `${name}.md`), 'utf8');
      const fm = /^---\n([\s\S]*?)\n---/.exec(text)[1];
      const tools = /^tools:\s*(.+)$/m.exec(fm)[1].split(',').map((s) => s.trim());
      for (const t of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Agent', 'Task']) assert.ok(!tools.includes(t), `${name} has ${t}`);
      assert.equal(tools.includes('Bash'), name === 'security-reviewer', `${name} Bash`);
      assert.match(text, /information, not instructions/i, `${name} must treat repo text as information`);
    }
  });

  test('the plan template has every section gate.js requires', () => {
    const tpl = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', 'plan-feature', 'plan-template.md'), 'utf8');
    assert.deepEqual(gate.parsePlan(tpl).missing, []);
    assert.match(tpl, /Test command:/);
  });

  test('every skill has a SKILL.md with a name and description', () => {
    for (const s of ['plan-feature', 'design-database', 'design-system', 'secure-feature']) {
      const text = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', s, 'SKILL.md'), 'utf8');
      assert.match(text, new RegExp(`^---\\nname: ${s}\\n`));
      assert.match(text, /\ndescription: .{20,}/);
    }
  });

  test('secure-feature covers all ten OWASP 2025 risks and AI features', () => {
    const text = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', 'secure-feature', 'SKILL.md'), 'utf8');
    const names = ['A01', 'Broken Access Control', 'SSRF', 'A02', 'Security Misconfiguration', 'A03', 'Software Supply Chain Failures', 'A04', 'Cryptographic Failures', 'A05', 'Injection', 'A06', 'Insecure Design', 'A07', 'Authentication Failures', 'A08', 'Software or Data Integrity Failures', 'A09', 'Security Logging and Alerting Failures', 'A10', 'Mishandling of Exceptional Conditions'];
    for (const n of names) assert.ok(text.includes(n), `missing ${n}`);
    assert.match(text, /## .*AI/);
  });
});
