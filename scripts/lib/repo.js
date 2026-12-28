'use strict';
/** Runs read-only git queries against the user's project. */

const { execFileSync } = require('child_process');

function git(ctx, args) {
  try {
    return execFileSync('git', ['-C', ctx.projectDir, ...args], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (_) {
    return null;
  }
}

function gitLines(ctx, args) {
  return (git(ctx, args) || '').split('\n').map((s) => s.trim()).filter(Boolean);
}

function gitIgnored(ctx, abs) {
  try {
    execFileSync('git', ['-C', ctx.projectDir, 'check-ignore', '-q', abs], { timeout: 4000, stdio: 'ignore' });
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = { git, gitLines, gitIgnored };
