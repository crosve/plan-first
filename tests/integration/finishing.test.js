'use strict';
/** Stop: when a plan closes, and the once-per-turn reminder. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  makeProject,
  ctxOf,
  assertDenied,
  setMtime,
  planText,
  approve,
  finishPlan,
} = require('../helpers');

describe('finishing a plan', () => {
  test('nothing to check when there is no approved plan', () => {
    const P = makeProject();
    assert.equal(P.run('stop', { prompt_id: 't1' }), null);
  });

  test('reminds once per turn and never loops', () => {
    const P = makeProject();
    approve(P);
    const r = P.run('stop', { prompt_id: 't1' });
    assert.equal(r.decision, 'block');
    assert.match(r.reason, /isn't finished yet/);
    assert.equal(P.run('stop', { prompt_id: 't1' }), null, 'second stop in the same turn');
    assert.equal(P.run('stop', { prompt_id: 't2', stop_hook_active: true }), null, 'stop_hook_active');
    assert.equal(P.run('stop', { prompt_id: 't3' }).decision, 'block', 'next turn reminds again');
  });

  test('closes the plan and locks again only when review PASS and the test command passed after the last change', () => {
    const P = makeProject();
    const rel = approve(P);
    const r = finishPlan(P, rel);
    assert.match(r.systemMessage, /is finished/);
    assertDenied(P.writeTool('src/app.js'), 'locked again');
    assert.equal(P.state().finished[0].plan, rel);
    assert.match(ctxOf(P.say('what next?')), /finished and code is locked again/);
  });

  test('a test pass from before the last code change does not count', () => {
    const P = makeProject();
    const rel = approve(P);
    P.post('Bash', { command: 'npm test' });
    P.post('Write', { file_path: P.abs('src/app.js'), content: 'x' });
    P.run('subagent-stop', { agent_type: 'plan-first:security-reviewer', last_assistant_message: 'VERDICT: PASS' });
    setMtime(P.write(rel.replace(/\.md$/, '.review.md'), 'VERDICT: PASS\n'), Date.now() + 5000);
    const r = P.run('stop', { prompt_id: 't' });
    assert.equal(r.decision, 'block');
    assert.match(r.reason, /hasn't passed since the last code change/);
  });

  test('a background run, a different command or a failed run does not count as a pass', () => {
    const P = makeProject();
    const rel = approve(P);
    P.post('Write', { file_path: P.abs('src/app.js'), content: 'x' });
    P.run('subagent-stop', { agent_type: 'plan-first:security-reviewer', last_assistant_message: 'VERDICT: PASS' });
    setMtime(P.write(rel.replace(/\.md$/, '.review.md'), 'VERDICT: PASS\n'), Date.now() + 5000);
    P.post('Bash', { command: 'npm test', run_in_background: true });
    P.post('Bash', { command: 'npm test -- --grep one' });
    assert.equal(P.run('stop', { prompt_id: 'a' }).decision, 'block');
    P.post('Bash', { command: 'npm  test' }); // same command, extra space
    P.run('post-tool-failure', { tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1' });
    assert.equal(P.run('stop', { prompt_id: 'b' }).decision, 'block', 'latest run failed');
    P.post('Bash', { command: 'npm test' });
    assert.match(P.run('stop', { prompt_id: 'c' }).systemMessage, /is finished/);
  });

  test('review FAIL, a stale review, or no word from the security-reviewer agent keeps it open', () => {
    const P = makeProject();
    const rel = approve(P);
    const review = rel.replace(/\.md$/, '.review.md');
    P.post('Write', { file_path: P.abs('src/app.js'), content: 'x' });
    setMtime(P.write(review, 'VERDICT: FAIL\n'), Date.now() + 5000);
    P.post('Bash', { command: 'npm test' });
    assert.match(P.run('stop', { prompt_id: 'a' }).reason, /VERDICT: PASS/);
    setMtime(P.write(review, 'VERDICT: PASS\n'), Date.now() + 5000);
    assert.match(P.run('stop', { prompt_id: 'b' }).reason, /security-reviewer agent hasn't returned/);
    P.run('subagent-stop', { agent_type: 'plan-first:security-reviewer', last_assistant_message: 'VERDICT: PASS' });
    setMtime(P.abs(review), Date.now() - 600_000);
    assert.match(P.run('stop', { prompt_id: 'c' }).reason, /older than the last code change/);
  });

  test('git add/commit and tests after the review are not code changes; npm install is', () => {
    const P = makeProject();
    const rel = approve(P);
    P.post('Write', { file_path: P.abs('src/app.js'), content: 'x' });
    P.run('subagent-stop', { agent_type: 'plan-first:security-reviewer', last_assistant_message: 'VERDICT: PASS' });
    setMtime(P.write(rel.replace(/\.md$/, '.review.md'), 'VERDICT: PASS\n'), Date.now() + 5000);
    P.post('Bash', { command: 'npm test' });
    P.post('Bash', { command: 'git add -A' });
    P.post('Bash', { command: 'git commit -m "feat: greeting"' });
    P.post('Write', { file_path: P.abs('docs/plans/2026-12-28-greeting.notes.md'), content: 'notes' });
    P.post('Bash', { command: 'npm install left-pad' });
    assert.equal(P.run('stop', { prompt_id: 'a' }).decision, 'block', 'npm install changed code');
    P.run('subagent-stop', { agent_type: 'plan-first:security-reviewer', last_assistant_message: 'VERDICT: PASS' });
    setMtime(P.abs(rel.replace(/\.md$/, '.review.md')), Date.now() + 10000);
    P.post('Bash', { command: 'npm test' });
    P.post('Bash', { command: 'git commit -am "chore"' });
    assert.match(P.run('stop', { prompt_id: 'b' }).systemMessage, /is finished/);
  });

  test('verdicts are also read from the Agent tool result', () => {
    const P = makeProject();
    setMtime(P.write('docs/plans/2026-12-28-greeting.md', planText()), Date.now() - 60_000);
    P.post('Agent', { subagent_type: 'plan-first:senior-swe', prompt: 'review' }, { tool_response: { content: [{ type: 'text', text: 'ok\nVERDICT: READY' }] } });
    P.write('docs/plans/2026-12-28-greeting.senior.md', 'VERDICT: READY\n');
    assert.match(P.say('approve plan').systemMessage, /Plan approved/);
  });

  test('the plan closes when the work is finished during the reminded continuation (stop_hook_active)', () => {
    // Found in a live run: Claude stops, is reminded the tests haven't passed, runs them, then stops again
    // with stop_hook_active set. That second stop must close the plan (without ever blocking).
    const P = makeProject();
    const rel = approve(P);
    P.post('Write', { file_path: P.abs('src/app.js'), content: 'x' });
    P.run('subagent-stop', { agent_type: 'plan-first:security-reviewer', last_assistant_message: 'VERDICT: PASS' });
    setMtime(P.write(rel.replace(/\.md$/, '.review.md'), 'VERDICT: PASS\n'), Date.now() + 5000);
    assert.equal(P.run('stop', { prompt_id: 'turn' }).decision, 'block', 'first stop: tests not run yet');
    P.post('Bash', { command: 'npm test' });
    const r = P.run('stop', { prompt_id: 'turn', stop_hook_active: true });
    assert.match(r.systemMessage, /is finished/);
    assert.equal(P.state().finished[0].plan, rel);
    assert.equal(P.run('stop', { prompt_id: 'turn', stop_hook_active: true }), null, 'never blocks while continuing');
  });
});
