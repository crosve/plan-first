'use strict';
/** Small, dependency-free helpers (paths, hashing, strings). */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

/** realpath that also works for files that don't exist yet. */
function realish(p) {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync.native(abs);
  } catch (_) {
    const parent = path.dirname(abs);
    if (parent === abs) return abs;
    return path.join(realish(parent), path.basename(abs));
  }
}

/** Windows and macOS file systems usually ignore case, so paths are compared that way there. */
const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

function isInside(child, parent) {
  const fold = (p) => (CASE_INSENSITIVE ? String(p).toLowerCase() : String(p));
  const rel = path.relative(fold(parent), fold(child));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function normCmd(s) {
  return String(s || '').trim().replace(/\s+/g, ' ');
}

function uniq(list) {
  return [...new Set(list)];
}

function partLabel(ap) {
  return ap && ap.part ? ` (part ${ap.part[0]} of ${ap.part[1]})` : '';
}

module.exports = {
  sha256,
  realish,
  isInside,
  toPosix,
  normCmd,
  uniq,
  partLabel,
};
