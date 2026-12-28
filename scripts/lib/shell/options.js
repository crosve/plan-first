'use strict';
/** Builds the options the shell analyser needs for one project (git aliases, package.json scripts). */

const fs = require('fs');
const path = require('path');
const { git } = require('../repo');

function shellOpts(ctx, ps) {
  const scriptsCache = new Map();
  return {
    ps,
    ctx,
    cwd: ctx.projectDir,
    gitAlias(sub) {
      const out = git(ctx, ['config', '--get', `alias.${sub}`]);
      return out ? out.trim() : null;
    },
    /** package.json scripts of the folder a command runs in (the project root unless it `cd`s). */
    pkgScripts(dir) {
      const d = dir || ctx.projectDir;
      if (!scriptsCache.has(d)) {
        let scripts = {};
        try {
          scripts = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).scripts || {};
        } catch (_) {
          scripts = {};
        }
        scriptsCache.set(d, scripts);
      }
      return scriptsCache.get(d);
    },
  };
}

module.exports = { shellOpts };
