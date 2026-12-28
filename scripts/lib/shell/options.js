'use strict';
/** Builds the options the shell analyser needs for one project (git aliases, package.json scripts). */

const fs = require('fs');
const path = require('path');
const { git } = require('../repo');

function shellOpts(ctx, ps) {
  let scriptsCache;
  return {
    ps,
    ctx,
    cwd: ctx.projectDir,
    gitAlias(sub) {
      const out = git(ctx, ['config', '--get', `alias.${sub}`]);
      return out ? out.trim() : null;
    },
    pkgScripts() {
      if (scriptsCache === undefined) {
        try {
          scriptsCache = JSON.parse(fs.readFileSync(path.join(ctx.projectDir, 'package.json'), 'utf8')).scripts || {};
        } catch (_) {
          scriptsCache = {};
        }
      }
      return scriptsCache;
    },
  };
}

module.exports = { shellOpts };
