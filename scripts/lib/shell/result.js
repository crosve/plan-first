'use strict';
/** Helpers for combining the results of analysing nested commands. */

const { CAT_RANK, SAFE_TARGETS } = require('./vocab');

/** Classify one simple command (already split into words). */
/** Copy the outward / destructive / blocked flags of a nested command onto the whole command. */
function absorb(res, info) {
  if (!info) return;
  if (info.risky) res.risky.push(info.risky);
  if (info.push) res.push = true;
  if (info.dynamic) res.dynamic = true;
  if (info.blockedWhy) res.blocked.push(info.blockedWhy);
  if (info.protectedCli) res.protectedHit = true;
}

function worstCat(sub) {
  let w = 'read';
  for (const s of sub.segments.concat(sub.nested || [])) {
    if (s.risky) continue; // destructive parts are gated by `allow risky step` instead
    if (CAT_RANK[s.cat] > CAT_RANK[w]) w = s.cat;
  }
  if (fileWrites(sub).length && CAT_RANK[w] < CAT_RANK.build) w = 'build';
  return w;
}

function mergeInto(res, sub) {
  res.risky.push(...sub.risky);
  res.blocked.push(...(sub.blocked || []));
  if (sub.dynamicWrite) res.dynamicWrite = true;
  if (sub.push) res.push = true;
  if (sub.subst) res.subst = true;
  if (sub.parseError && !res.parseError) res.parseError = sub.parseError;
  res.writeTargets.push(...sub.writeTargets);
  if (sub.protectedHit) res.protectedHit = true;
  sub.ops.forEach((o) => res.ops.add(o));
  res.nested = (res.nested || []).concat(sub.segments, sub.nested || []);
  if (sub.dynamic) res.dynamic = true;
}

function fileWrites(a) {
  return a.writeTargets.filter((t) => !SAFE_TARGETS.has(String(t).toLowerCase()));
}

module.exports = {
  absorb,
  worstCat,
  mergeInto,
  fileWrites,
};
