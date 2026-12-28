'use strict';
/**
 * Shared helpers for plan-first's tests.
 *
 * makeProject() builds a throwaway git project and a throwaway plugin data
 * folder in the system temp directory, then feeds gate.js the same JSON that
 * Claude Code's hooks would send. When an assertion about a PreToolUse call
 * fails, the message includes `gate.explain()`: which module classified each
 * part of the command and which rule made the decision.
 *
 * Fake secrets are assembled at runtime so no test file contains a real-looking key.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PLUGIN_ROOT = path.resolve(__dirname, '..');
const GATE = path.join(PLUGIN_ROOT, 'scripts', 'gate.js');
const gate = require(GATE);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function tmp(prefix) {
  // .native expands Windows short names (RUNNER~1), matching what the gate sees.
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function sh(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
}

function makeProject(opts = {}) {
  const dir = tmp('pf-proj-');
  const data = tmp('pf-data-');
  if (opts.git !== false) {
    sh(dir, 'init', '-q');
    sh(dir, 'config', 'user.email', 'test@example.com');
    sh(dir, 'config', 'user.name', 'Test');
    sh(dir, 'config', 'commit.gpgsign', 'false');
  }
  const files = {
    'src/app.js': 'module.exports = () => "hi";\n',
    'src/util.js': 'module.exports = 1;\n',
    'src/extra.js': 'module.exports = 2;\n',
    'src/more.js': 'module.exports = 3;\n',
    'src/auth/login.js': 'module.exports = {};\n',
    'package.json': JSON.stringify({ name: 'demo', scripts: { test: 'node --test', deploy: 'vercel --prod', lint: 'eslint .' } }, null, 2),
    'README.md': '# demo\n',
    ...(opts.files || {}),
  };
  const env = {
    HOME: os.homedir(),
    PATH: process.env.PATH,
    CLAUDE_PLUGIN_DATA: data,
    CLAUDE_PROJECT_DIR: dir,
    CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT,
  };
  const P = {
    dir,
    data,
    env,
    session: 's1',
    write(rel, text) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
      return abs;
    },
    abs(rel) {
      return path.join(dir, rel);
    },
    run(event, input = {}) {
      return gate.run(event, { session_id: P.session, cwd: dir, ...input }, env);
    },
    pre(tool, toolInput, extra = {}) {
      const input = { session_id: P.session, cwd: dir, tool_name: tool, tool_input: toolInput, ...extra };
      // Dry-run explanation first (saves nothing), so a failing assertion can say which module decided.
      lastExplain = gate.explain(input, env);
      return gate.run('pre-tool', input, env);
    },
    bash(command, extra = {}) {
      return P.pre('Bash', { command }, extra);
    },
    writeTool(rel, content = 'x', extra = {}) {
      return P.pre('Write', { file_path: path.isAbsolute(rel) ? rel : path.join(dir, rel), content }, extra);
    },
    post(tool, toolInput, extra = {}) {
      return P.run('post-tool', { tool_name: tool, tool_input: toolInput, tool_response: {}, ...extra });
    },
    say(prompt, extra = {}) {
      return P.run('prompt', { prompt, ...extra });
    },
    state() {
      const dirp = path.join(data, 'projects');
      const f = fs.readdirSync(dirp).find((n) => n.endsWith('.json'));
      return JSON.parse(fs.readFileSync(path.join(dirp, f), 'utf8'));
    },
  };
  for (const [rel, text] of Object.entries(files)) P.write(rel, text);
  if (opts.git !== false && opts.commit !== false) {
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'init');
  }
  return P;
}

const denied = (r) => !!(r && r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'deny');
const why = (r) => (r && r.hookSpecificOutput && r.hookSpecificOutput.permissionDecisionReason) || '';
const ctxOf = (r) => (r && r.hookSpecificOutput && r.hookSpecificOutput.additionalContext) || '';

/** The explanation of the last PreToolUse call, for failure messages. */
let lastExplain = null;
function explained() {
  return lastExplain ? `\n\nHow plan-first decided:\n${lastExplain.text}` : '';
}

function assertAllowed(r, label) {
  assert.ok(!denied(r), `${label || 'action'} should be allowed but was blocked: ${why(r)}${explained()}`);
}
function assertDenied(r, label, re) {
  assert.ok(denied(r), `${label || 'action'} should be blocked but was allowed${explained()}`);
  if (re) assert.match(why(r), re, `${label}: wrong reason${explained()}`);
}

function setMtime(abs, ms) {
  const t = new Date(ms);
  fs.utimesSync(abs, t, t);
}

function planText(o = {}) {
  const omit = o.omit || [];
  let t = '# Plan: friendly greeting\n\n';
  if (o.part) t += `Part: ${o.part}\n`;
  if (o.buildsOn) t += `Builds on: ${o.buildsOn}\n`;
  for (const s of gate.REQUIRED_SECTIONS) {
    if (omit.includes(s)) continue;
    t += `\n## ${s}\n\n`;
    if (s === 'How it is tested') {
      if (o.test !== null) t += `Test command: \`${o.test === undefined ? 'npm test' : o.test}\`\n`;
    } else t += `Plain-English details for ${s}.\n`;
  }
  return t + (o.extra || '');
}

/** Write a plan plus a genuine senior READY review for it. */
function readyPlan(P, name = '2026-12-28-greeting', o = {}) {
  const rel = `docs/plans/${name}.md`;
  setMtime(P.write(rel, planText(o)), Date.now() - 60_000);
  if (o.agentVerdict !== false) {
    P.run('subagent-stop', { agent_type: 'plan-first:senior-swe', last_assistant_message: 'Findings: none blocking.\n\nVERDICT: READY' });
  }
  P.write(`docs/plans/${name}.senior.md`, o.seniorText || '# Senior review\n\nNo blocking findings.\n\nVERDICT: READY\n');
  return rel;
}

function approve(P, name, o) {
  const rel = readyPlan(P, name, o);
  const r = P.say('approve plan');
  assert.match(r.systemMessage, /Plan approved/, `approval failed: ${r.systemMessage}`);
  return rel;
}

/** Do everything needed to finish an approved plan, then fire Stop. */
function finishPlan(P, rel, o = {}) {
  P.post('Write', { file_path: P.abs('src/app.js'), content: 'changed' });
  P.run('subagent-stop', { agent_type: 'plan-first:security-reviewer', last_assistant_message: 'No findings.\nVERDICT: PASS' });
  setMtime(P.write(rel.replace(/\.md$/, '.review.md'), '# Security review\n\nVERDICT: PASS\n'), Date.now() + 5000);
  P.post('Bash', { command: o.test || 'npm test' });
  return P.run('stop', { prompt_id: o.promptId || 'finish-turn' });
}

const fake = {
  aws: () => 'AKIA' + 'QWERTYUIOPASDFGH',
  github: () => 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8',
  stripe: () => 'sk_' + 'live_' + 'abcdefghijklmnopqrstuvwx1234',
  privateKey: () => '-----BEGIN ' + 'RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----',
  anthropic: () => 'sk-' + 'ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123456789',
};

/** Path to a module under scripts/lib, for unit tests. */
const LIB = path.join(PLUGIN_ROOT, 'scripts', 'lib');
function lib(rel) {
  return require(path.join(LIB, rel));
}

/** An empty analysis result, for calling classifiers directly. */
function blankRes() {
  return lib('shell/analyze').analyzeShell('');
}

/** A real plan-first context for a project made with makeProject(). */
function ctxFor(P, input = {}) {
  return lib('state').makeCtx({ session_id: P.session, cwd: P.dir, ...input }, P.env, {});
}

module.exports = {
  lib,
  blankRes,
  ctxFor,
  PLUGIN_ROOT,
  GATE,
  gate,
  tmp,
  sh,
  makeProject,
  denied,
  why,
  ctxOf,
  explained,
  assertAllowed,
  assertDenied,
  setMtime,
  planText,
  readyPlan,
  approve,
  finishPlan,
  fake,
};
