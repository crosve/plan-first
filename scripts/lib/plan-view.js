'use strict';
/**
 * The plan page: a read-only HTML view of a plan, kept next to it as
 * docs/plans/<name>.html. plan-first writes it (Claude never does), so what the
 * user reads is always exactly the plan file, plus where it stands: what
 * `approve plan` still needs, or whether it's approved or finished.
 *
 * Claude publishes the file as an Artifact when it can. Otherwise the user
 * opens it in a browser. The page has no scripts, no forms and no network
 * requests, and it can't approve anything.
 */

const fs = require('fs');
const path = require('path');
const { approvalChecks, currentApproval, listPlans, readProjectFile } = require('./plans');
const { esc, inline, renderMarkdown, slug } = require('./markdown');
const { loadState } = require('./state');
const { isInside, realish } = require('./util');

const PAGE_MARK = '<!-- plan-first:plan-page -->';

/** Sections a developer needs but the user can skip; shown folded. */
const TECHNICAL = new Set(['how it works', 'data', 'build steps']);

const META_KEYS = ['date', 'request', 'part', 'builds on', 'branch'];

function viewRel(planRel) {
  return planRel.replace(/\.md$/i, '.html');
}

/** Split a plan into its title, header lines and `##` sections (ignoring headings inside code blocks). */
function splitPlan(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(-->|$)/g, '').split('\n');
  let title = '';
  const pre = [];
  const sections = [];
  let fence = null;
  for (const line of lines) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) fence = fence ? (line.trim().startsWith(fence) ? null : fence) : f[1];
    const h = !fence && !f && /^\s{0,3}(#{1,2})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h && h[1] === '#' && !title && !sections.length) title = h[2];
    else if (h && h[1] === '##') sections.push({ heading: h[2], body: [] });
    else if (sections.length) sections[sections.length - 1].body.push(line);
    else pre.push(line);
  }
  const meta = [];
  const rest = [];
  for (const line of pre) {
    const m = /^[ \t>*-]*(?:\*\*)?([A-Za-z][A-Za-z ]{1,30}?)(?:\s*\([^)]*\))?:(?:\*\*)?[ \t]+(.+)$/.exec(line);
    if (m && META_KEYS.includes(m[1].trim().toLowerCase())) meta.push({ key: m[1].trim(), value: m[2].trim() });
    else rest.push(line);
  }
  return { title: title.replace(/^plan\s*:\s*/i, '').trim(), meta, intro: rest.join('\n'), sections: sections.map((s) => ({ heading: s.heading, body: s.body.join('\n') })) };
}

/** Where a plan stands: approved, finished, ready for approval, or not ready yet (with the checklist). */
function planStatus(ctx, state, plan) {
  const active = currentApproval(ctx, state);
  if (active && active.plan === plan.rel) return { state: 'approved', checks: [] };
  if (state.finished.some((f) => f.plan === plan.rel && f.hash === plan.hash)) return { state: 'finished', checks: [] };
  const { checks } = approvalChecks(ctx, state, plan);
  return { state: checks.every((c) => c.ok) ? 'ready' : 'not-ready', checks };
}

const STATUS_TEXT = {
  ready: ['Ready for your approval', 'Every check below has passed. Read the plan, then decide.'],
  'not-ready': ['Not ready for approval yet', "Claude is still working on the plan. These are the checks it has to pass before you can approve it."],
  approved: ['Approved: being built', 'You approved this plan, so Claude is building it now. Code locks again when it is built, reviewed and tested.'],
  finished: ['Finished', 'This plan has been built, security-reviewed and tested.'],
};

function when(ms) {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

const CSS = `
/* Layout: one readable column. Header, where it stands, then the plan; technical sections folded. */
:root{
  --bg:#f5f8f7;--surface:#ffffff;--fg:#132322;--muted:#506664;--line:#d5e0de;
  --accent:#0f766e;--accent-soft:#e1f2ef;--ok:#157a3c;--warn:#a1530a;--warn-soft:#fbf1e2;--mark:#fde68a;--mark-fg:#3b2a00;
  --sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --mono:ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
  --bg:#0d1716;--surface:#142120;--fg:#e2edeb;--muted:#93aaa7;--line:#263836;
  --accent:#5cc6b8;--accent-soft:#15302d;--ok:#5fd38a;--warn:#f0b45c;--warn-soft:#33250f;--mark:#6b5410;--mark-fg:#fff3c4;color-scheme:dark}}
:root[data-theme="dark"]{
  --bg:#0d1716;--surface:#142120;--fg:#e2edeb;--muted:#93aaa7;--line:#263836;
  --accent:#5cc6b8;--accent-soft:#15302d;--ok:#5fd38a;--warn:#f0b45c;--warn-soft:#33250f;--mark:#6b5410;--mark-fg:#fff3c4;color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 var(--sans);
  padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
.page{max-width:46rem;margin:0 auto;padding-block:2.5rem 4rem;display:grid;gap:2rem}
.page>*{min-width:0}
header{display:grid;gap:.6rem}
.eyebrow{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;font-size:.78rem;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:600}
.chip{border:1px solid var(--line);border-radius:999px;padding:.05rem .6rem;letter-spacing:.04em}
h1{font-size:clamp(1.7rem,4.5vw,2.3rem);line-height:1.15;margin:0;text-wrap:balance;letter-spacing:-.01em}
.asked{margin:0;color:var(--muted)}
.asked q{color:var(--fg)}
dl.meta{display:flex;flex-wrap:wrap;gap:.25rem 1.5rem;margin:0;font-size:.9rem}
dl.meta div{display:flex;gap:.4rem}
dl.meta dt{color:var(--muted)}
dl.meta dd{margin:0;font-variant-numeric:tabular-nums}
.status{background:var(--surface);border:1px solid var(--line);border-left:6px solid var(--muted);border-radius:10px;padding:1.1rem 1.25rem;display:grid;gap:.6rem}
.status.ready,.status.approved,.status.finished{border-left-color:var(--ok)}
.status.not-ready{border-left-color:var(--warn)}
.status h2{margin:0;font-size:1.15rem}
.status p{margin:0}
.checks{list-style:none;margin:0;padding:0;display:grid;gap:.45rem}
.checks li{display:grid;grid-template-columns:1.4rem 1fr;gap:.5rem;align-items:start}
.checks .icon{font-weight:700;text-align:center}
.checks .yes .icon{color:var(--ok)}
.checks .no .icon{color:var(--warn)}
.checks small{display:block;color:var(--muted);font-size:.88rem}
.phrase{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;background:var(--accent-soft);border-radius:8px;padding:.7rem .9rem}
.phrase kbd{font:600 .95rem var(--mono);background:var(--surface);color:var(--accent);border:1px solid var(--line);border-radius:6px;padding:.15rem .55rem}
nav.toc{font-size:.9rem}
nav.toc h2{font-size:.78rem;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0 0 .4rem}
nav.toc ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:.35rem}
nav.toc a{display:inline-block;padding:.15rem .6rem;border-radius:999px;border:1px solid var(--line);color:var(--fg);text-decoration:none}
nav.toc a:hover{border-color:var(--accent);color:var(--accent)}
nav.toc a.tech{color:var(--muted)}
main{display:grid;gap:2.25rem}
section{display:grid;gap:.25rem;scroll-margin-top:1rem}
section>h2{font-size:1.3rem;margin:0;padding-bottom:.35rem;border-bottom:1px solid var(--line);text-wrap:balance}
details.tech{border:1px solid var(--line);border-radius:10px;background:var(--surface);padding:.2rem 1.1rem}
details.tech>summary{cursor:pointer;list-style:none;display:flex;flex-wrap:wrap;gap:.6rem;align-items:baseline;padding:.75rem 0}
details.tech>summary::-webkit-details-marker{display:none}
details.tech>summary h2{font-size:1.2rem;margin:0}
details.tech>summary span{font-size:.8rem;color:var(--muted)}
details.tech>summary::before{content:"\\25B8";color:var(--accent)}
details.tech[open]>summary::before{content:"\\25BE"}
details.tech[open]{padding-bottom:1rem}
.body h3,.body h4,.body h5{margin:1.2rem 0 .3rem;font-size:1.05rem}
.body p{margin:.5rem 0}
.body ul,.body ol{margin:.5rem 0;padding-left:1.4rem}
.body li{margin:.2rem 0}
.body li::marker{color:var(--accent)}
.body blockquote{margin:.6rem 0;padding:.1rem 1rem;border-left:3px solid var(--line);color:var(--muted)}
.body code{font:.88em var(--mono);background:var(--accent-soft);padding:.05rem .3rem;border-radius:4px;overflow-wrap:anywhere}
.body pre{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:.8rem 1rem;overflow-x:auto}
.body pre code{background:none;padding:0;overflow-wrap:normal}
.body a{color:var(--accent)}
.body hr{border:0;border-top:1px solid var(--line);margin:1rem 0}
.table{overflow-x:auto;margin:.6rem 0;border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%;font-size:.93rem;background:var(--surface)}
th,td{text-align:left;vertical-align:top;padding:.5rem .75rem;border-bottom:1px solid var(--line)}
th{font-size:.8rem;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
tr:last-child td{border-bottom:0}
mark.needs{background:var(--mark);color:var(--mark-fg);font-weight:700;font-size:.85em;padding:.05rem .35rem;border-radius:4px;letter-spacing:.03em}
.box{display:inline-block;box-sizing:border-box;width:1.05em;height:1.05em;border:1.5px solid var(--muted);border-radius:3px;font-size:.9em;line-height:.95em;text-align:center;vertical-align:-.15em;color:var(--ok);font-weight:700}
.box.done{border-color:var(--ok)}
footer{border-top:1px solid var(--line);padding-top:1rem;font-size:.85rem;color:var(--muted);display:grid;gap:.3rem}
footer p{margin:0}
footer code{font-family:var(--mono)}
a:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
`;

function statusBlock(status) {
  const [head, line] = STATUS_TEXT[status.state];
  let html = `<aside class="status ${status.state}" aria-label="Where this plan stands"><h2>${head}</h2><p>${line}</p>`;
  if (status.checks.length) {
    html +=
      '<ul class="checks">' +
      status.checks
        .map((c) => `<li class="${c.ok ? 'yes' : 'no'}"><span class="icon" aria-hidden="true">${c.ok ? '&#10003;' : '&#8226;'}</span><span>${esc(c.label)}<span class="visually-hidden">${c.ok ? ' (done)' : ' (not yet)'}</span>${c.ok ? '' : `<small>${esc(c.note)}</small>`}</span></li>`)
        .join('') +
      '</ul>';
  }
  if (status.state === 'ready') {
    html += '<div class="phrase"><span>To approve it, type this in Claude Code:</span><kbd>approve plan</kbd><span>To change anything, tell Claude what to change.</span></div>';
  }
  return html + '</aside>';
}

/** The page for one plan, as an HTML fragment (the Artifact tool adds the document skeleton). */
function planPage(plan, status) {
  const p = splitPlan(plan.text);
  const title = p.title || path.basename(plan.rel, '.md');
  const meta = p.meta.filter((m) => !/^request/i.test(m.key) && !/^part$/i.test(m.key));
  const request = p.meta.find((m) => /^request/i.test(m.key));
  const part = p.meta.find((m) => /^part$/i.test(m.key));
  const used = new Set();
  const ids = p.sections.map((s) => {
    let id = slug(s.heading);
    while (used.has(id)) id += '-x';
    used.add(id);
    return id;
  });

  const sections = p.sections
    .map((s, k) => {
      const body = `<div class="body">${renderMarkdown(s.body, { shift: 1 })}</div>`;
      const h = inline(s.heading);
      if (TECHNICAL.has(s.heading.trim().toLowerCase())) {
        return `<details class="tech" id="${ids[k]}"><summary><h2>${h}</h2><span>Technical detail, for a developer</span></summary>${body}</details>`;
      }
      return `<section id="${ids[k]}"><h2>${h}</h2>${body}</section>`;
    })
    .join('\n');

  return [
    PAGE_MARK,
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<meta name="claude:viewport-fit-sides" content="cover">',
    `<title>${esc(title)}</title>`,
    `<style>${CSS}.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}</style>`,
    '<div class="page">',
    '<header>',
    `<div class="eyebrow"><span>Plan for your approval</span>${part ? `<span class="chip">Part ${esc(part.value)}</span>` : ''}</div>`,
    `<h1>${inline(title)}</h1>`,
    request ? `<p class="asked">You asked: <q>${inline(request.value.replace(/^["“]|["”]$/g, ''))}</q></p>` : '',
    meta.length ? `<dl class="meta">${meta.map((m) => `<div><dt>${esc(m.key)}</dt><dd>${inline(m.value)}</dd></div>`).join('')}</dl>` : '',
    p.intro.trim() ? `<div class="body">${renderMarkdown(p.intro, { shift: 1 })}</div>` : '',
    '</header>',
    statusBlock(status),
    p.sections.length
      ? `<nav class="toc" aria-label="Sections"><h2>In this plan</h2><ul>${p.sections
          .map((s, k) => `<li><a href="#${ids[k]}"${TECHNICAL.has(s.heading.trim().toLowerCase()) ? ' class="tech"' : ''}>${inline(s.heading)}</a></li>`)
          .join('')}</ul></nav>`
      : '',
    `<main>${sections}</main>`,
    '<footer>',
    `<p>This page shows <code>${esc(plan.rel)}</code>${when(plan.mtimeMs) ? `, last changed ${esc(when(plan.mtimeMs))}` : ''}. plan-first makes it from the plan file, so the two always match.</p>`,
    '<p>Reading this page approves nothing. Only typing <code>approve plan</code> in Claude Code does.</p>',
    '</footer>',
    '</div>',
    '',
  ]
    .filter((x) => x !== '')
    .join('\n');
}

/** Write a file without following a symlink at the target: write a temp file beside it, then rename over it. */
function writeSafely(abs, text) {
  const tmpFile = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpFile, text, { flag: 'wx' });
  try {
    fs.renameSync(tmpFile, abs);
  } catch (e) {
    fs.rmSync(tmpFile, { force: true });
    throw e;
  }
}

/** Is this file a plan page plan-first keeps (docs/plans/<plan>.html next to an existing plan)? */
function isPlanPagePath(ctx, abs) {
  const rel = path.relative(ctx.projectDir, realish(abs)).split(path.sep).join('/');
  if (!/^docs\/plans\/\d{4}-\d{2}-\d{2}-[^/]+\.html$/i.test(rel) || /\.(senior|review|notes)\.html$/i.test(rel)) return false;
  return fs.existsSync(path.join(ctx.projectDir, rel.replace(/\.html$/i, '.md')));
}

/**
 * Bring the pages of the newest plan and the approved one up to date.
 * Never overwrites a file plan-first didn't make, never follows a symlink, and
 * never writes outside the project. Returns the pages it wrote.
 */
function refreshPlanPages(ctx, state, only) {
  if (ctx.dryRun) return [];
  state = state || loadState(ctx);
  const rels = new Set();
  if (only) rels.add(only);
  else {
    const newest = listPlans(ctx)[0];
    if (newest) rels.add(newest.rel);
    if (state.approved) rels.add(state.approved.plan);
  }
  const written = [];
  for (const rel of rels) {
    const plan = readProjectFile(ctx, rel);
    if (!plan) continue;
    const abs = path.join(ctx.projectDir, viewRel(rel));
    if (!isInside(realish(path.dirname(abs)), realish(ctx.projectDir))) continue;
    let existing = null;
    try {
      const st = fs.lstatSync(abs);
      if (!st.isFile()) continue;
      existing = fs.readFileSync(abs, 'utf8');
      if (!existing.startsWith(PAGE_MARK)) continue;
    } catch (_) {
      existing = null;
    }
    const html = planPage(plan, planStatus(ctx, state, plan));
    if (html === existing) continue;
    writeSafely(abs, html);
    written.push(viewRel(rel));
  }
  return written;
}

module.exports = { PAGE_MARK, viewRel, splitPlan, planStatus, planPage, refreshPlanPages, isPlanPagePath };
