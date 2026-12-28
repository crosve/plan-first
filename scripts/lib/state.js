'use strict';
/** Per-project lock state, kept outside the repo in the plugin's data folder and signed so hand edits are ignored. */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { realish, sha256, uniq } = require('./util');

function makeCtx(input, env, opts) {
  const home = realish(env.HOME || env.USERPROFILE || os.homedir());
  const dataDir = realish(env.CLAUDE_PLUGIN_DATA || path.join(home, '.claude', 'plugins', 'data', 'plan-first'));
  const projectDir = realish(env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
  const pluginRoot = realish(env.CLAUDE_PLUGIN_ROOT || path.join(__dirname, '..'));
  const tmpDirs = uniq([realish(os.tmpdir()), ...(process.platform === 'win32' ? [] : [realish('/tmp')])]);
  if (input.scratchpad_dir) tmpDirs.push(realish(String(input.scratchpad_dir)));
  return {
    input,
    env,
    home,
    dataDir,
    projectDir,
    pluginRoot,
    tmpDirs,
    stateFile: path.join(dataDir, 'projects', sha256(projectDir).slice(0, 24) + '.json'),
    sessionId: String(input.session_id || ''),
    agentType: String(input.agent_type || ''),
    now: (opts && opts.now) || Date.now(),
  };
}

function freshState(ctx) {
  return {
    version: 1,
    projectDir: ctx.projectDir,
    seq: 0,
    approved: null,
    finished: [],
    cancelled: [],
    lastChange: null,
    testPass: null,
    verdicts: {},
    quickFix: null,
    push: null,
    risky: null,
    remindedKey: null,
    notice: null,
  };
}

function stateKey(ctx) {
  const f = path.join(ctx.dataDir, '.state-key');
  try {
    const k = fs.readFileSync(f);
    if (k.length >= 32) return k;
  } catch (_) {
    /* create it below */
  }
  fs.mkdirSync(ctx.dataDir, { recursive: true, mode: 0o700 });
  const k = crypto.randomBytes(32);
  try {
    fs.writeFileSync(f, k, { mode: 0o600, flag: 'wx' });
    return k;
  } catch (_) {
    return fs.readFileSync(f);
  }
}

function signState(ctx, body) {
  return crypto.createHmac('sha256', stateKey(ctx)).update(body).digest('hex');
}

function loadState(ctx) {
  try {
    const raw = JSON.parse(fs.readFileSync(ctx.stateFile, 'utf8'));
    if (raw && raw.version === 1 && typeof raw.sig === 'string') {
      const sig = raw.sig;
      delete raw.sig;
      const want = signState(ctx, JSON.stringify(raw));
      // A state file that wasn't written by plan-first (bad or missing signature) is ignored: locked.
      if (sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) {
        return Object.assign(freshState(ctx), raw);
      }
    }
  } catch (_) {
    /* missing or unreadable state means "locked", the safe default */
  }
  return freshState(ctx);
}

function saveState(ctx, state) {
  delete state._dirty;
  delete state.sig;
  const body = JSON.stringify(state);
  const out = JSON.stringify(Object.assign({}, state, { sig: signState(ctx, body) }));
  fs.mkdirSync(path.dirname(ctx.stateFile), { recursive: true });
  const tmp = `${ctx.stateFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, ctx.stateFile);
}

function nextSeq(state) {
  state.seq = (state.seq || 0) + 1;
  state._dirty = true;
  return state.seq;
}

function markCodeChange(ctx, state) {
  state.lastChange = { seq: nextSeq(state), at: ctx.now };
}

function quickFixOk(ctx, state) {
  return !!(state.quickFix && state.quickFix.sessionId === ctx.sessionId);
}

function riskyOk(ctx, state) {
  return !!(state.risky && state.risky.sessionId === ctx.sessionId);
}

function pushOk(ctx, state) {
  const p = state.push;
  const changeSeq = state.lastChange ? state.lastChange.seq : 0;
  return !!(p && p.sessionId === ctx.sessionId && p.changeSeq === changeSeq);
}

module.exports = {
  makeCtx,
  loadState,
  saveState,
  nextSeq,
  markCodeChange,
  quickFixOk,
  riskyOk,
  pushOk,
  freshState,
};
