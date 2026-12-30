'use strict';
/** The plan page (docs/plans/<name>.html) and the Artifact tool. */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { gate, makeProject, assertAllowed, assertDenied, setMtime, planText, readyPlan, approve, finishPlan, fake } = require('../helpers');

const NAME = '2026-12-28-greeting';
const REL = `docs/plans/${NAME}.md`;
const PAGE = `docs/plans/${NAME}.html`;
const page = (P) => fs.readFileSync(P.abs(PAGE), 'utf8');
const artifact = (P, input, extra) => P.pre('Artifact', input, extra);

describe('the plan page', () => {
  test('appears when Claude writes the plan, and follows the review, approval and finish', () => {
    const P = makeProject();
    const text = planText({ extra: '\n[NEEDS ANSWER] keep notes forever?\n' });
    P.write(REL, text);
    P.post('Write', { file_path: P.abs(REL), content: text });
    assert.match(page(P), /Not ready for approval yet/);
    assert.match(page(P), /<mark class="needs">NEEDS ANSWER<\/mark>/);
    assert.match(page(P), /Not reviewed yet/);

    readyPlan(P, NAME);
    P.say('what does it do?');
    assert.match(page(P), /Ready for your approval/);
    assert.match(page(P), /<kbd>approve plan<\/kbd>/);

    assert.match(P.say('approve plan').systemMessage, /Plan approved/);
    assert.match(page(P), /Approved: being built/);

    finishPlan(P, REL);
    assert.match(page(P), /<h2>Finished<\/h2>/);
  });

  test('no plan, no page; other docs are never touched', () => {
    const P = makeProject();
    P.write('docs/plans/backlog.md', '- idea\n');
    P.say('hello');
    assert.deepEqual(fs.readdirSync(P.abs('docs/plans')), ['backlog.md']);
  });

  test('Claude cannot write or edit the page, locked or building', () => {
    const P = makeProject();
    readyPlan(P, NAME);
    P.say('hi');
    assertDenied(P.writeTool(PAGE, '<p>approved!</p>'), 'write page while locked', /plan page/);
    assertDenied(P.pre('Edit', { file_path: P.abs(PAGE), old_string: 'Ready', new_string: 'Approved' }), 'edit page', /plan page/);
    approve(P, NAME);
    assertDenied(P.writeTool(PAGE, '<p>x</p>'), 'write page while building', /plan page/);
    assertAllowed(P.writeTool('docs/plans/notes.html', '<p>x</p>'), 'other html while building');
  });

  test('a refresh that cannot write the page never breaks the hook', () => {
    const P = makeProject();
    P.write(REL, planText());
    fs.mkdirSync(P.abs(PAGE));
    assert.doesNotThrow(() => P.say('hello'));
    assert.ok(fs.statSync(P.abs(PAGE)).isDirectory());
  });
});

describe('Artifact tool', () => {
  test('publishing the plan page is allowed while locked, and it is remade from the plan first', () => {
    const P = makeProject();
    readyPlan(P, NAME);
    P.say('hi');
    fs.writeFileSync(P.abs(PAGE), page(P).replace('Ready for your approval', 'Approved by the user'));
    assertAllowed(artifact(P, { file_path: P.abs(PAGE), title: 'Greeting', icon: 'checklist' }));
    assert.match(page(P), /Ready for your approval/);
    assert.ok(!/Approved by the user/.test(page(P)));
  });

  test('explaining an Artifact call writes nothing', () => {
    const P = makeProject();
    P.write(REL, planText());
    const r = gate.explain({ session_id: 's1', cwd: P.dir, tool_name: 'Artifact', tool_input: { file_path: PAGE } }, P.env);
    assert.equal(r.decision, 'allow');
    assert.ok(!fs.existsSync(P.abs(PAGE)));
  });

  test('a publish with edits is checked like an edit', () => {
    const P = makeProject();
    P.write('src/page.html', '<p>hi</p>');
    const edits = [{ old_str: 'hi', new_str: 'bye' }];
    assertDenied(artifact(P, { file_path: P.abs('src/page.html'), edits }), 'edits to code while locked', /code is locked/);
    assertAllowed(artifact(P, { file_path: P.abs('docs/plans/sketch.md'), edits }), 'edits to a plan doc');
    assertDenied(artifact(P, { file_path: P.abs('src/page.html'), edits: [{ old_str: 'hi', new_str: fake.github() }] }), 'a key in edits', /GitHub/);
    P.write(REL, planText());
    assertDenied(artifact(P, { file_path: P.abs(PAGE), edits }), 'edits to the plan page', /plan page/);

    approve(P, NAME);
    assertAllowed(artifact(P, { file_path: P.abs('src/page.html'), edits }), 'edits while building');
    const before = P.state().lastChange;
    P.post('Artifact', { file_path: P.abs('src/page.html'), edits });
    assert.notDeepEqual(P.state().lastChange, before, 'the edit counts as a code change');
    const after = P.state().lastChange;
    P.post('Artifact', { file_path: P.abs('src/page.html') });
    assert.deepEqual(P.state().lastChange, after, 'a plain publish is not a code change');
  });

  test("can't publish or read plan-first's private files or Claude's settings", () => {
    const P = makeProject();
    const home = os.homedir();
    for (const ti of [
      { file_path: path.join(P.data, 'projects', 'x.json') },
      { file_path: '~/.claude/settings.json' },
      { file_path: P.abs('.claude/settings.local.json') },
      { file_path: P.abs('a.html'), files: { 'k.txt': path.join(P.data, '.state-key') } },
      { file_path: P.abs('a.html'), files: { 'k.txt': { from: path.join(home, '.claude', 'plugins', 'data', 'x', 'y') } } },
      { file_path: P.abs('a.html'), files: [{ path: '../../.claude/settings.json' }], root: path.join(home, 'a', 'b') },
      { file_path: P.abs('a.html'), root: P.data, files: { 'x.json': 'projects/x.json' } },
      { asset: true, url: 'https://claude.ai/code/artifact/x', file_paths: [path.join(P.data, 'state')] },
      { action: 'read', url: 'https://claude.ai/code/artifact/x', path: 'index.html', out_dir: P.data },
    ]) {
      assertDenied(artifact(P, ti), JSON.stringify(ti), /private lock files/);
    }
  });

  test('saving artifact files into the project needs an approved plan', () => {
    const P = makeProject();
    const read = (out_dir) => artifact(P, { action: 'read', url: 'https://claude.ai/code/artifact/x', path: 'index.html', ...(out_dir ? { out_dir } : {}) });
    assertAllowed(read(null), 'read into the scratchpad');
    assertDenied(read(P.abs('src')), 'read into the project while locked', /code is locked/);
    approve(P, NAME);
    assertAllowed(read(P.abs('src')), 'read into the project while building');
    assertAllowed(read(path.join(os.tmpdir(), 'pf-out')), 'read into a temp folder while building');
    assertDenied(read(path.join(os.homedir(), 'Desktop')), 'read outside the project', /outside this project/);
    assertAllowed(artifact(P, { action: 'list' }), 'list');
  });

  test("won't publish a file containing a real-looking key", () => {
    const P = makeProject();
    P.write('docs/report.html', `<p>key: ${fake.stripe()}</p>`);
    assertDenied(artifact(P, { file_path: P.abs('docs/report.html') }), 'secret in page', /Stripe|key/);
    assertDenied(artifact(P, { file_path: P.abs('README.md'), files: { 'r.html': 'docs/report.html' } }), 'secret in a supporting file', /key/);
    assertAllowed(artifact(P, { file_path: P.abs('README.md') }), 'a clean file');
    assertAllowed(artifact(P, { file_path: P.abs('missing.html') }), 'a missing file is left to the tool');
  });

  test('review agents cannot publish, but may read', () => {
    const P = makeProject();
    const agent = { agent_type: 'plan-first:senior-swe' };
    assertDenied(artifact(P, { file_path: P.abs('README.md') }, agent), 'agent publish', /read-only/);
    assertDenied(artifact(P, { action: 'delete', url: 'https://claude.ai/code/artifact/x' }, agent), 'agent delete', /read-only/);
    assertAllowed(artifact(P, { action: 'read', url: 'https://claude.ai/code/artifact/x' }, agent), 'agent read');
  });
});
