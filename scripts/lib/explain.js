'use strict';
/**
 * Turns plan-first's reasoning into readable lines: which module classified
 * each part of a command, and which module made the final decision. Used by
 * `node scripts/gate.js explain "<command>"` and by the tests when they fail.
 */

const LABELS = {
  read: 'read-only',
  test: 'runs tests or lint',
  'git-local': 'local git (add/commit)',
  build: 'changes things (needs an approved plan)',
  push: 'outward (needs `approve push`)',
};

function segmentText(info) {
  if (info.seg) {
    const words = info.seg.words.join(' ');
    const redirs = info.seg.redirects.map((r) => `${r.op}${r.target}`).join(' ');
    return [words, redirs].filter(Boolean).join(' ');
  }
  return info.name || '(empty)';
}

function describeSegment(info) {
  const indent = '  '.repeat((info.depth || 0) + 1);
  const where = info.by ? `${info.by}${info.rule ? ` (${info.rule})` : ''}` : 'unclassified';
  const extras = [];
  if (info.risky) extras.push(`destructive: ${info.risky}`);
  if (info.blockedWhy) extras.push('always blocked');
  if (info.dynamic) extras.push("can't tell what it runs");
  const lines = [`${indent}\`${segmentText(info)}\` → ${where}: ${LABELS[info.cat] || info.cat}${extras.length ? `; ${extras.join('; ')}` : ''}`];
  for (const n of info.notes || []) lines.push(`${indent}  · ${n}`);
  for (const c of info.children || []) lines.push(...describeSegment(c));
  return lines;
}

/** Lines describing a shell analysis (result of analyzeShell). */
function shellLines(a) {
  const lines = [];
  for (const s of a.segments.concat(a.nested || [])) lines.push(...describeSegment(s));
  for (const n of a.notes || []) lines.push(`  · ${n}`);
  if (a.push) lines.push('  needs: `approve push`');
  if (a.risky.length) lines.push(`  needs: \`allow risky step\` (${a.risky.join('; ')})`);
  return lines;
}

function modeLine(mode, active) {
  const parts = [];
  if (mode.agent) parts.push('a read-only review agent');
  if (active) parts.push(`building ${active.plan}`);
  else parts.push('locked');
  if (mode.quick) parts.push('quick fix active');
  return `mode: ${parts.join(', ')}`;
}

module.exports = { shellLines, modeLine, LABELS };
