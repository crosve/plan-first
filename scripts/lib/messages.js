'use strict';
/** Plain-English messages Claude sees when something is blocked, and the one-time grant check. */

const { pushOk, riskyOk } = require('./state');
const { uniq } = require('./util');

const PROTECTED_MSG =
  "plan-first: this would change plan-first's own lock state, the plugin itself, or Claude Code's settings. " +
  "That is always blocked, so the lock can't be switched off from inside a session. If the user wants to change " +
  'plan-first or their settings, they can do it themselves outside Claude.';

const PROTECTED_READ_MSG =
  "plan-first: this would read plan-first's private lock files. That is blocked so the lock can't be forged. " +
  'There is nothing useful to read there; ask the user if you need to know the lock state.';

const AGENT_MSG =
  'plan-first: review agents (repo-explorer, senior-swe, security-reviewer) are read-only. They may read files and run ' +
  'read-only, test, lint and audit commands, but never change anything. Report findings to the main session instead.';

function secretMsg(label, where) {
  return (
    `plan-first: this looks like ${label} written into ${where || 'a command'}. Real keys must never go into code, plans or ` +
    'commands. Put the real value in an environment variable (for example in a .env file that git ignores) and read it ' +
    'from there. If this is a fake value for a test, make it obviously fake (for example include "EXAMPLE").'
  );
}

function pageMsg(rel) {
  return (
    `plan-first: ${rel} is the plan page. plan-first makes it from the plan file so the two always match, and ` +
    `nobody edits it by hand. To change what it says, change the plan (${String(rel).replace(/\.html$/i, '.md')}).`
  );
}

function envMsg(file) {
  return (
    `plan-first: ${file} would be committed, but it holds settings and secrets and git isn't ignoring it. ` +
    `Add it to .gitignore (and unstage it with \`git restore --staged ${file}\` if needed) before committing. ` +
    'Commit a .env.example with fake values instead.'
  );
}

function lockedMsg(ctx, state, detail) {
  const notice = state.notice ? `\n\n${state.notice}` : '';
  return (
    `plan-first: code is locked. ${detail}\n` +
    'Nothing in this project can change until the user approves a plan. To go ahead:\n' +
    '- For a feature or any real change: follow the plan-feature skill: explore, ask the user about outcomes, write ' +
    'docs/plans/<date>-<name>.md, get the senior-swe review, then ask the user to type `approve plan`.\n' +
    '- For a tiny change to at most 3 existing files (no logins, payments, database structure, secrets, packages or ' +
    'deployment files): ask the user to type `quick fix`.\n' +
    'While locked you can still read files, run known test and lint commands, and write plans or notes in docs/plans/.' +
    notice
  );
}

function riskyMsg(reasons) {
  return (
    `plan-first: this is a destructive step that can't be undone (${uniq(reasons).join('; ')}). It is blocked even with ` +
    'an approved plan. Explain to the user in plain English exactly what it would delete or reset and why it is ' +
    'needed. If they want it, they type `allow risky step`, which allows one such command in this session.'
  );
}

function pushMsg(ctx, state) {
  const cancelled =
    state.push && state.push.sessionId === ctx.sessionId && !pushOk(ctx, state)
      ? ' The earlier `approve push` was cancelled because code changed after it.'
      : '';
  return (
    'plan-first: pushing, opening or changing pull requests, publishing, deploying and other GitHub (or GitLab/' +
    `Bitbucket) changes need the user's OK every time.${cancelled} First show the user: the repo, the branch, ` +
    'the commits that will go up (`git log --oneline <base>..HEAD`), and a plain-English summary of what changes. ' +
    'Then ask them to type `approve push`. It allows one push or pull request in this session. A force push also ' +
    'needs `allow risky step`.'
  );
}

/** A "no", plus the module whose rule said no (shown by `explain` and failing tests). */
function deny(reason, by) {
  return { deny: reason, by: by || 'unknown' };
}

/** Grant the action only if every one-time permission it needs is present. */
function requireGrants(ctx, state, need) {
  const risky = need.risky || [];
  const missing = [];
  if (risky.length && !riskyOk(ctx, state)) missing.push(riskyMsg(risky));
  if (need.push && !pushOk(ctx, state)) missing.push(pushMsg(ctx, state));
  if (missing.length) return deny(missing.join('\n\n'), 'messages.js (one-time grants: `allow risky step` / `approve push`)');
  const used = [risky.length ? '`allow risky step`' : null, need.push ? '`approve push`' : null].filter(Boolean);
  return { consume: { risky: risky.length > 0, push: !!need.push }, by: used.length ? `messages.js (uses ${used.join(' and ')})` : null };
}

module.exports = {
  pageMsg,
  PROTECTED_MSG,
  PROTECTED_READ_MSG,
  AGENT_MSG,
  secretMsg,
  envMsg,
  lockedMsg,
  riskyMsg,
  pushMsg,
  deny,
  requireGrants,
};
