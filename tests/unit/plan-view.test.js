'use strict';
/** Unit tests for scripts/lib/plan-view.js */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { lib, makeProject, ctxFor, planText, setMtime } = require('../helpers');

const V = lib('plan-view');
const { freshState, loadState } = lib('state');

const REL = 'docs/plans/2026-12-30-greeting.md';
const PAGE = 'docs/plans/2026-12-30-greeting.html';

describe('plan-view.js', () => {
  test('viewRel and splitPlan: title, header lines, sections (not headings inside code)', () => {
    assert.equal(V.viewRel(REL), PAGE);
    const p = V.splitPlan('# Plan: Say hi\n\nDate: 2026-12-30\nRequest (the user\'s words): "say hi"\n**Part:** 1 of 2\nSome intro.\n<!-- note -->\n\n## What you will get\n\n```\n## not a section\n```\n\n## Data\n\nnone\n');
    assert.equal(p.title, 'Say hi');
    assert.deepEqual(p.meta.map((m) => m.key), ['Date', 'Request', 'Part']);
    assert.equal(p.meta[2].value, '1 of 2');
    assert.match(p.intro, /Some intro/);
    assert.ok(!/note/.test(p.intro));
    assert.deepEqual(p.sections.map((s) => s.heading), ['What you will get', 'Data']);
    assert.match(p.sections[0].body, /## not a section/);
    assert.equal(V.splitPlan('no title').title, '');
  });

  test('planPage: a fragment with the mark, title, status, sections, folded technical detail, and no script', () => {
    const html = V.planPage({ rel: REL, text: planText({ part: '1 of 1' }) + '\n<script>x</script>', mtimeMs: Date.UTC(2026, 11, 30, 9, 5) }, { state: 'ready', checks: [{ label: 'Every section is filled in', ok: true, note: '' }] });
    assert.ok(html.startsWith(V.PAGE_MARK));
    assert.ok(!/<!doctype|<html|<body/i.test(html), 'the Artifact tool adds the skeleton');
    assert.match(html, /<title>friendly greeting<\/title>/);
    assert.match(html, /Ready for your approval/);
    assert.match(html, /<kbd>approve plan<\/kbd>/);
    assert.match(html, /<details class="tech" id="how-it-works">/);
    assert.match(html, /<section id="what-you-will-get">/);
    assert.match(html, /2026-12-30 09:05 UTC/);
    assert.ok(!/<script|<form|<button|<input|https?:\/\/(?!example)/i.test(html.replace(/&lt;script&gt;/g, '')), 'no scripts, forms or outside requests');
    assert.match(html, /Part 1 of 1/);
  });

  test('planPage: each status, notes only on failed checks, fallback title, repeated headings', () => {
    const plan = { rel: REL, text: '## Data\n\n## Data\n', mtimeMs: NaN };
    const nr = V.planPage(plan, { state: 'not-ready', checks: [{ label: 'A', ok: true, note: 'PASSED-NOTE' }, { label: 'B', ok: false, note: 'Fix <it>' }] });
    assert.match(nr, /Not ready for approval yet/);
    assert.ok(!/PASSED-NOTE/.test(nr));
    assert.ok(!/last changed/.test(nr), 'no date when the time is unknown');
    assert.match(nr, /Fix &lt;it&gt;/);
    assert.ok(!/<kbd>/.test(nr), 'the phrase is only shown when the plan is ready');
    assert.match(nr, /<title>2026-12-30-greeting<\/title>/);
    assert.match(nr, /id="data".*id="data-x"/s);
    assert.match(V.planPage(plan, { state: 'approved', checks: [] }), /Approved: being built/);
    assert.match(V.planPage(plan, { state: 'finished', checks: [] }), /Finished/);
  });

  test('planStatus follows approvalChecks, approval and finishing', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    setMtime(P.write(REL, planText()), Date.now() - 60_000);
    const plan = () => lib('plans').readProjectFile(ctx, REL);
    const state = freshState(ctx);
    let st = V.planStatus(ctx, state, plan());
    assert.equal(st.state, 'not-ready');
    assert.deepEqual(st.checks.map((c) => [c.key, c.ok]), [['sections', true], ['answers', true], ['tests', true], ['review', false]]);
    assert.equal(st.checks[3].note, 'Not reviewed yet.');
    P.write(REL.replace('.md', '.senior.md'), 'VERDICT: READY\n');
    state.verdicts.senior = { verdict: 'READY', at: Date.now(), seq: 1 };
    assert.equal(V.planStatus(ctx, state, plan()).state, 'ready');
    state.approved = { plan: REL, hash: plan().hash };
    assert.equal(V.planStatus(ctx, state, plan()).state, 'approved');
    state.approved = null;
    state.finished.push({ plan: REL, hash: plan().hash });
    assert.equal(V.planStatus(ctx, state, plan()).state, 'finished');
  });

  test('refreshPlanPages writes the newest plan page, only when it changed, and never in a dry run', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    assert.deepEqual(V.refreshPlanPages(ctx), [], 'no plans, no page');
    P.write(REL, planText());
    assert.deepEqual(V.refreshPlanPages(ctx), [PAGE]);
    assert.deepEqual(V.refreshPlanPages(ctx), [], 'unchanged, so not rewritten');
    assert.deepEqual(fs.readdirSync(P.abs('docs/plans')).filter((n) => n.endsWith('.tmp')), [], 'no temp files left behind');
    P.write(REL, planText({ extra: '\nmore\n' }));
    assert.deepEqual(V.refreshPlanPages({ ...ctx, dryRun: true }), []);
    assert.deepEqual(V.refreshPlanPages(ctx), [PAGE]);
    assert.match(fs.readFileSync(P.abs(PAGE), 'utf8'), /more/);
    assert.deepEqual(V.refreshPlanPages(ctx, loadState(ctx), 'docs/plans/2026-01-01-missing.md'), []);
  });

  test('refreshPlanPages never overwrites a file it did not make, and never follows a symlink', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    P.write(REL, planText());
    P.write(PAGE, '<p>the user\'s own page</p>');
    assert.deepEqual(V.refreshPlanPages(ctx), []);
    assert.equal(fs.readFileSync(P.abs(PAGE), 'utf8'), "<p>the user's own page</p>");
    fs.rmSync(P.abs(PAGE));
    const target = path.join(P.data, 'outside.txt');
    fs.writeFileSync(target, V.PAGE_MARK + 'keep');
    try {
      fs.symlinkSync(target, P.abs(PAGE));
    } catch (_) {
      return; // symlinks need extra rights on Windows
    }
    assert.deepEqual(V.refreshPlanPages(ctx), []);
    assert.equal(fs.readFileSync(target, 'utf8'), V.PAGE_MARK + 'keep');
  });

  test('refreshPlanPages also keeps the approved plan page current when a newer plan exists', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    setMtime(P.write(REL, planText()), Date.now() - 60_000);
    const NEWER = 'docs/plans/2026-12-31-other.md';
    P.write(NEWER, planText());
    const state = freshState(ctx);
    state.approved = { plan: REL, hash: lib('plans').readProjectFile(ctx, REL).hash };
    assert.deepEqual(V.refreshPlanPages(ctx, state).sort(), [PAGE, 'docs/plans/2026-12-31-other.html']);
    assert.match(fs.readFileSync(P.abs(PAGE), 'utf8'), /Approved: being built/);
  });

  test('isPlanPagePath: the .html next to an existing plan, not sidecars or other files', () => {
    const P = makeProject();
    const ctx = ctxFor(P);
    P.write(REL, planText());
    assert.ok(V.isPlanPagePath(ctx, P.abs(PAGE)));
    for (const rel of ['docs/plans/2026-12-30-other.html', 'docs/plans/2026-12-30-greeting.senior.html', 'docs/2026-12-30-greeting.html', 'src/index.html']) assert.ok(!V.isPlanPagePath(ctx, P.abs(rel)), rel);
  });
});
