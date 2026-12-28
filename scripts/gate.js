#!/usr/bin/env node
'use strict';
/**
 * plan-first gate: the lock behind the plan-first Claude Code plugin.
 *
 * Node.js only, no dependencies. hooks/hooks.json runs it as
 *     node gate.js <event>
 * where <event> is one of:
 *     session-start, prompt, pre-tool, post-tool, post-tool-failure,
 *     subagent-stop, stop
 * It reads the hook input (JSON) on stdin and prints the hook's answer (JSON)
 * on stdout. It never prints an "allow" decision: when it has no objection it
 * stays silent, so Claude Code's normal permission prompts still apply.
 *
 * This is a guardrail, not a security barrier. It reads commands as text and
 * cannot see what project scripts do once they are running.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PHRASES = {
  'approve plan': 'approvePlan',
  'quick fix': 'quickFix',
  'allow risky step': 'allowRisky',
  'approve push': 'approvePush',
  'cancel plan': 'cancelPlan',
};

const REQUIRED_SECTIONS = [
  'What you will get',
  'Who can do what',
  'What could go wrong',
  'Questions and answers',
  'Choices I made for you',
  'Size and parts',
  'How it works',
  'Data',
  'Security',
  'How it is tested',
  'How to undo it',
  'Done when',
  'Build steps',
];

const QUICK_FIX_MAX_FILES = 3;
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'Monitor']);
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep']);
const PLAN_NAME_RE = /^\d{4}-\d{2}-\d{2}-.+\.md$/i;
const SIDECAR_RE = /\.(senior|review|notes)\.md$/i;
const PLAN_DOC_RE = /^docs\/plans\/[^/]+\.md$/i;
const CAT_RANK = { read: 0, test: 1, 'git-local': 2, build: 3, push: 4 };
const OUTPUT_REDIRS = new Set(['>', '>>', '>|', '&>', '&>>']);
const SAFE_TARGETS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', '$null', 'nul']);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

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

function isInside(child, parent) {
  const rel = path.relative(parent, child);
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

// ---------------------------------------------------------------------------
// Context and state (kept outside the repo, in the plugin's data folder)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

function isPlanName(base) {
  return PLAN_NAME_RE.test(base) && !SIDECAR_RE.test(base);
}

function readProjectFile(ctx, rel) {
  const abs = path.join(ctx.projectDir, rel);
  try {
    const text = fs.readFileSync(abs, 'utf8');
    const st = fs.statSync(abs);
    return { rel, abs, text, mtimeMs: st.mtimeMs, hash: sha256(text) };
  } catch (_) {
    return null;
  }
}

function listPlans(ctx) {
  const dir = path.join(ctx.projectDir, 'docs', 'plans');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
  return names
    .filter(isPlanName)
    .map((n) => {
      try {
        const st = fs.statSync(path.join(dir, n));
        return st.isFile() ? { rel: `docs/plans/${n}`, mtimeMs: st.mtimeMs } : null;
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs || (a.rel < b.rel ? 1 : -1));
}

function sidecar(rel, kind) {
  return rel.replace(/\.md$/i, `.${kind}.md`);
}

function stripTicks(s) {
  return String(s || '').trim().replace(/^`+|`+$/g, '').trim();
}

function parsePlan(text) {
  const headings = new Set();
  const re = /^#{1,4}\s+(.+?)\s*#*\s*$/gm;
  let m;
  while ((m = re.exec(text))) {
    headings.add(m[1].replace(/^\d+[.)]\s*/, '').replace(/[*_`]/g, '').trim().toLowerCase());
  }
  const missing = REQUIRED_SECTIONS.filter((s) => !headings.has(s.toLowerCase()));
  const tm = /^[ \t>*-]*(?:\*\*)?Test command:(?:\*\*)?[ \t]*(.*)$/im.exec(text);
  const pm = /^[ \t>*-]*(?:\*\*)?Part:(?:\*\*)?[ \t]*(\d+)\s*of\s*(\d+)/im.exec(text);
  const bm = /^[ \t>*-]*(?:\*\*)?Builds on:(?:\*\*)?[ \t]*(.*)$/im.exec(text);
  let buildsOn = bm ? stripTicks(bm[1]) : '';
  if (/^(none|n\/a|-|nothing|no)?\.?$/i.test(buildsOn)) buildsOn = null;
  return {
    missing,
    needsAnswer: /\[NEEDS ANSWER\]/i.test(text),
    testCommand: tm ? stripTicks(tm[1]) : '',
    part: pm ? [Number(pm[1]), Number(pm[2])] : null,
    buildsOn,
  };
}

function normalizePlanRef(v) {
  let s = stripTicks(v).replace(/^\.\//, '');
  if (!s.includes('/')) s = `docs/plans/${s}`;
  if (!/\.md$/i.test(s)) s += '.md';
  return s;
}

/** The last `VERDICT: X` line in a text, or null. */
function lastVerdict(text) {
  const re = /^[\s>*_`#-]*VERDICT:\s*\**\s*(NOT READY|READY|PASS|FAIL)\b/gim;
  let m;
  let last = null;
  while ((m = re.exec(String(text || '')))) last = m[1].toUpperCase();
  return last;
}

/** A test command must be able to fail: no pipes, ||, ;, & or tricks. */
function testCommandProblem(cmd) {
  if (!cmd || /^<.*>$/.test(cmd) || /\b(TODO|TBD)\b/i.test(cmd)) {
    return 'the plan has no real `Test command:` line in "How it is tested"';
  }
  const t = tokenize(cmd, false);
  if (t.error) return `the test command can't be read (${t.error})`;
  const bad = [...t.ops].filter((o) => o !== '&&');
  if (bad.length) {
    const names = uniq(bad.map((o) => (o === ';' ? '; or a line break' : o)));
    return `the test command uses ${names.join(', ')}, which could hide a failing test`;
  }
  if (t.substs.length) return 'the test command uses command substitution, which could hide what really runs';
  for (const seg of t.segments) {
    const first = (seg.words[0] || '').toLowerCase();
    if (first === '!') return 'the test command starts with `!`, which turns a failure into a pass';
    if (['true', ':', 'echo', 'printf', 'exit', 'false', 'sleep', 'cat', 'ls', 'test', '['].includes(first)) {
      return `the test command (\`${cmd}\`) doesn't run any tests`;
    }
  }
  return null;
}

function currentApproval(ctx, state) {
  const ap = state.approved;
  if (!ap) return null;
  const p = readProjectFile(ctx, ap.plan);
  if (p && p.hash === ap.hash) return ap;
  state.approved = null;
  state.cancelled.push({ plan: ap.plan, at: ctx.now, reason: p ? 'edited' : 'removed' });
  state.notice =
    `Approval for ${ap.plan} was cancelled because the plan ${p ? 'changed' : 'was removed'} after it was approved. ` +
    'Code is locked again. After the senior review checks the new version, the user must type `approve plan` again.';
  state._dirty = true;
  return null;
}

// ---------------------------------------------------------------------------
// Secrets, protected paths, sensitive files
// ---------------------------------------------------------------------------

const SECRET_PATTERNS = [
  ['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['an AWS secret key', /aws_?secret_?access_?key["']?\s*[:=]\s*["']?[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/i],
  ['a GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['a GitHub token', /\bgithub_pat_[A-Za-z0-9_]{50,}\b/],
  ['a GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ['a Stripe live key', /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/],
  ['a Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ['an Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['an OpenAI API key', /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['a private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/],
  ['a SendGrid key', /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/],
  ['an npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['a Hugging Face token', /\bhf_[A-Za-z0-9]{30,}\b/],
  ['a Slack webhook URL', /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/[A-Za-z0-9]{20,}/],
];
const PLACEHOLDER_RE = /example|xxxx|0{8,}|your[_-]|placeholder|dummy|redacted|changeme|<[^>]*>/i;

function findSecret(text) {
  if (!text || typeof text !== 'string') return null;
  for (const [label, re] of SECRET_PATTERNS) {
    const g = new RegExp(re.source, re.flags + 'g');
    let m;
    while ((m = g.exec(text))) {
      if (!PLACEHOLDER_RE.test(m[0])) return label;
    }
  }
  // JWTs are often public (e.g. Supabase "anon" keys); only service-role ones are secrets.
  const jwt = /eyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{16,}/g;
  let j;
  while ((j = jwt.exec(text))) {
    try {
      const payload = Buffer.from(j[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      if (/"role"\s*:\s*"service_role"/.test(payload)) return 'a service-role key (full database access)';
    } catch (_) {
      /* not a JWT */
    }
  }
  return null;
}

const ENV_FILE_RE = /(^|\/)\.env(rc)?(\.[\w.-]+)?$/i;
const ENV_SAFE_RE = /\.(example|sample|template|dist|defaults?|schema)$/i;

function isEnvFile(p) {
  const s = toPosix(String(p));
  return ENV_FILE_RE.test(s) && !ENV_SAFE_RE.test(s);
}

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

function isProtectedPath(ctx, abs) {
  if (isInside(abs, ctx.dataDir)) return true;
  if (isInside(abs, path.join(ctx.home, '.claude', 'plugins'))) return true;
  if (isInside(abs, ctx.pluginRoot)) return true;
  const p = toPosix(abs);
  if (/\/\.claude\/settings(\.local)?\.json$/i.test(p)) return true;
  if (p === toPosix(path.join(ctx.home, '.claude.json'))) return true;
  if (/managed-settings\.json$/i.test(p)) return true;
  if (/\/Library\/Application Support\/ClaudeCode\//.test(p) || /^\/etc\/claude-code\//.test(p)) return true;
  return false;
}

function expandHome(ctx, cmd) {
  return String(cmd)
    .replace(/\$\{HOME\}|\$HOME/g, ctx.home)
    .replace(/(^|[\s='"(])~(?=\/)/g, (m, p1) => p1 + ctx.home);
}

/** Any mention of plan-first's private data folder (lock state and signing key). */
function mentionsDataDir(ctx, cmd) {
  const norm = expandHome(ctx, cmd);
  return norm.includes(ctx.dataDir) || /plugins[\\/]+data\b/i.test(norm) || /CLAUDE_PLUGIN_DATA|state-key/.test(norm);
}

/** Mentions of Claude Code's settings or the plugin itself: reading is fine, nothing else. */
function mentionsSettings(ctx, cmd) {
  const norm = expandHome(ctx, cmd);
  if (!isInside(ctx.projectDir, ctx.pluginRoot) && norm.includes(ctx.pluginRoot)) return true;
  if (/\.claude[\\/]+settings/i.test(norm) || /\.claude\.json\b/i.test(norm) || /\.claude[\\/]+plugins\b/i.test(norm)) return true;
  if (/managed-settings|disableAllHooks|allowManagedHooksOnly/i.test(norm)) return true;
  if (/(^|[\s='"/(:])\.claude([\\/\s'";)&|]|$)/i.test(norm) && (/setting/i.test(norm) || /[*?[]/.test(norm))) return true;
  return false;
}

const QUICK_FIX_BLOCKED = [
  [/(^|\/)(auth|authn|authz|login|logout|signin|sign-in|signup|sign-up|sessions?|passport|oauth|sso|saml|jwt|passwords?|permissions?|rbac|acl|policies|middleware)(\/|\.|-|_|$)/i, 'logins or access control'],
  [/(payment|billing|stripe|checkout|invoice|subscription|paypal|braintree|pricing|refund)/i, 'payments'],
  [/(^|\/)(migrations?|migrate|schema|schemas|prisma|db|database|models?|entities|seeds?)(\/|\.|$)|\.sql$/i, 'database structure'],
  [/(^|\/)\.env|secret|credential|\.pem$|\.key$|\.p12$|id_rsa|keystore/i, 'secrets'],
  [/(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|Pipfile(\.lock)?|uv\.lock|setup\.py|setup\.cfg|Gemfile(\.lock)?|go\.(mod|sum)|Cargo\.(toml|lock)|composer\.(json|lock)|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|[^/]*\.csproj|packages\.config|Podfile(\.lock)?|pubspec\.(yaml|lock)|mix\.(exs|lock))$/i, 'packages'],
  [/(^|\/)(Dockerfile[^/]*|docker-compose[^/]*|compose\.ya?ml|\.github\/|\.gitlab-ci\.yml|\.circleci\/|Jenkinsfile|azure-pipelines\.yml|bitbucket-pipelines\.yml|vercel\.json|netlify\.toml|fly\.toml|render\.yaml|railway\.(json|toml)|Procfile|app\.yaml|serverless\.ya?ml|firebase\.json|wrangler\.toml|[^/]*\.tf|[^/]*\.tfvars|terraform\/|k8s\/|kubernetes\/|helm\/|charts\/|deploy[^/]*|infra\/|nginx[^/]*\.conf)/i, 'deployment files'],
];

function quickFixBlockedReason(rel) {
  for (const [re, why] of QUICK_FIX_BLOCKED) if (re.test(rel)) return why;
  return null;
}

// ---------------------------------------------------------------------------
// Shell tokenizer
// ---------------------------------------------------------------------------

/**
 * Splits a shell command into segments (simple commands) with their words,
 * redirects and here-documents. It understands quotes, escapes, ; && || | &
 * and newlines, $( ) and backticks, <( ) and >( ), comments and here-docs.
 * Text inside substitutions is returned in `substs` so it can be checked too.
 */
function tokenize(src, ps) {
  src = String(src || '');
  const segments = [];
  const ops = new Set();
  const substs = [];
  const heredocQueue = [];
  let seg = newSeg();
  let word = null;
  let pendingRedir = null;
  let error = null;
  let i = 0;
  const n = src.length;

  function newSeg() {
    return { words: [], redirects: [], heredocs: [], after: null };
  }
  function add(s) {
    word = (word === null ? '' : word) + s;
  }
  function flushWord() {
    if (word === null) return;
    if (pendingRedir) {
      seg.redirects.push({ op: pendingRedir, target: word });
      if (pendingRedir === '<<' || pendingRedir === '<<-') {
        heredocQueue.push({ delim: word, strip: pendingRedir === '<<-', seg });
      }
      pendingRedir = null;
    } else {
      seg.words.push(word);
    }
    word = null;
  }
  function endSeg(op) {
    flushWord();
    if (pendingRedir) {
      error = error || 'a redirect has no target';
      pendingRedir = null;
    }
    if (op && !['(', ')', '{', '}'].includes(op)) ops.add(op);
    if (seg.words.length || seg.redirects.length) {
      seg.after = op;
      segments.push(seg);
    }
    seg = newSeg();
  }
  function readBalanced(start) {
    let depth = 1;
    let j = start;
    while (j < n) {
      const ch = src[j];
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === "'") {
        const k = src.indexOf("'", j + 1);
        if (k === -1) return null;
        j = k + 1;
        continue;
      }
      if (ch === '"') {
        let k = j + 1;
        while (k < n && src[k] !== '"') k += src[k] === '\\' ? 2 : 1;
        if (k >= n) return null;
        j = k + 1;
        continue;
      }
      if (ch === '<' && src[j + 1] === '<' && src[j + 2] !== '<') {
        // here-document inside $( ): skip its body so quotes in it don't confuse us
        const m = /^<<-?[ \t]*(['"]?)([A-Za-z_][\w-]*)\1/.exec(src.slice(j));
        if (m) {
          const nl = src.indexOf('\n', j);
          if (nl !== -1) {
            const strip = m[0].startsWith('<<-');
            let k = nl + 1;
            let found = false;
            while (k <= n) {
              let e = src.indexOf('\n', k);
              if (e === -1) e = n;
              const line = src.slice(k, e);
              if ((strip ? line.replace(/^\t+/, '') : line) === m[2]) {
                j = e;
                found = true;
                break;
              }
              k = e + 1;
              if (e === n) break;
            }
            if (found) continue;
          }
        }
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return { inner: src.slice(start, j), end: j + 1 };
      }
      j++;
    }
    return null;
  }
  function findBacktick(start) {
    let j = start;
    while (j < n) {
      if (src[j] === '\\') {
        j += 2;
        continue;
      }
      if (src[j] === '`') return j;
      j++;
    }
    return -1;
  }
  function readHeredocBodies() {
    while (heredocQueue.length) {
      const h = heredocQueue.shift();
      const body = [];
      while (i < n) {
        let j = src.indexOf('\n', i);
        if (j === -1) j = n;
        const line = src.slice(i, j);
        i = j + 1;
        const cmp = h.strip ? line.replace(/^\t+/, '') : line;
        if (cmp === h.delim) break;
        body.push(line);
      }
      h.seg.heredocs.push(body.join('\n'));
    }
  }

  while (i < n) {
    const c = src[i];
    if (!ps && c === '\\') {
      if (src[i + 1] === '\n') {
        i += 2;
        continue;
      }
      add(src[i + 1] || '');
      i += 2;
      continue;
    }
    if (ps && c === '`') {
      add(src[i + 1] || '');
      i += 2;
      continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j === -1) {
        error = error || 'a quote is never closed';
        add(src.slice(i + 1));
        i = n;
        break;
      }
      add(src.slice(i + 1, j));
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let buf = '';
      let closed = false;
      while (j < n) {
        const d = src[j];
        if (d === '"') {
          closed = true;
          break;
        }
        if (!ps && d === '\\' && j + 1 < n && '$`"\\\n'.includes(src[j + 1])) {
          buf += src[j + 1];
          j += 2;
          continue;
        }
        if (ps && d === '`') {
          buf += src[j + 1] || '';
          j += 2;
          continue;
        }
        if (d === '$' && src[j + 1] === '(') {
          const r = readBalanced(j + 2);
          if (!r) {
            error = error || 'a $( is never closed';
            j = n;
            break;
          }
          substs.push(r.inner);
          buf += '$(…)';
          j = r.end;
          continue;
        }
        if (!ps && d === '`') {
          const k = findBacktick(j + 1);
          if (k === -1) {
            error = error || 'a backtick is never closed';
            j = n;
            break;
          }
          substs.push(src.slice(j + 1, k));
          buf += '`…`';
          j = k + 1;
          continue;
        }
        buf += d;
        j++;
      }
      if (!closed) error = error || 'a quote is never closed';
      add(buf);
      i = j + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === '(') {
      const r = readBalanced(i + 2);
      if (!r) {
        error = error || 'a $( is never closed';
        i = n;
        break;
      }
      substs.push(r.inner);
      add('$(…)');
      i = r.end;
      continue;
    }
    if (!ps && c === '`') {
      const k = findBacktick(i + 1);
      if (k === -1) {
        error = error || 'a backtick is never closed';
        i = n;
        break;
      }
      substs.push(src.slice(i + 1, k));
      add('`…`');
      i = k + 1;
      continue;
    }
    if (!ps && (c === '<' || c === '>') && src[i + 1] === '(') {
      const r = readBalanced(i + 2);
      if (!r) {
        error = error || 'a process substitution is never closed';
        i = n;
        break;
      }
      substs.push(r.inner);
      add('<(…)');
      i = r.end;
      continue;
    }
    if (c === '#' && word === null) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '\n') {
      endSeg(';');
      i++;
      readHeredocBodies();
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      flushWord();
      i++;
      continue;
    }
    if (c === ';') {
      endSeg(';');
      i += src[i + 1] === ';' ? 2 : 1;
      continue;
    }
    if (c === '|') {
      if (src[i + 1] === '|') {
        endSeg('||');
        i += 2;
      } else if (src[i + 1] === '&') {
        endSeg('|&');
        i += 2;
      } else {
        endSeg('|');
        i++;
      }
      continue;
    }
    if (c === '&') {
      if (src[i + 1] === '&') {
        endSeg('&&');
        i += 2;
        continue;
      }
      if (src[i + 1] === '>') {
        flushWord();
        const op = src[i + 2] === '>' ? '&>>' : '&>';
        i += op.length;
        pendingRedir = op;
        continue;
      }
      endSeg('&');
      i++;
      continue;
    }
    if (c === '>' || c === '<') {
      let fd = null;
      if (word !== null && /^\d+$/.test(word)) {
        fd = word;
        word = null;
      } else {
        flushWord();
      }
      let op;
      if (c === '>') {
        if (src[i + 1] === '>') op = '>>';
        else if (src[i + 1] === '|') op = '>|';
        else if (src[i + 1] === '&') op = '>&';
        else op = '>';
      } else if (src.startsWith('<<<', i)) op = '<<<';
      else if (src.startsWith('<<-', i)) op = '<<-';
      else if (src[i + 1] === '<') op = '<<';
      else if (src[i + 1] === '&') op = '<&';
      else if (src[i + 1] === '>') op = '<>';
      else op = '<';
      i += op.length;
      if (op === '>&' || op === '<&') {
        const m = /^\s*(\d+|-)(?=$|[\s;|&)])/.exec(src.slice(i));
        if (m) {
          seg.redirects.push({ op, target: '&' + m[1], fd });
          i += m[0].length;
          continue;
        }
        op = op === '>&' ? '&>' : '<';
      }
      pendingRedir = op;
      continue;
    }
    if ((c === '(' || c === ')') && word === null) {
      endSeg(c);
      i++;
      continue;
    }
    if ((c === '{' || c === '}') && word === null && (i + 1 >= n || /[\s;]/.test(src[i + 1]))) {
      endSeg(c);
      i++;
      continue;
    }
    add(c);
    i++;
  }
  endSeg(null);
  return { segments, ops, substs, error };
}

// ---------------------------------------------------------------------------
// Command classification
// ---------------------------------------------------------------------------

const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', 'time', 'in', 'esac', 'coproc']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'ash']);
const PS_SHELLS = new Set(['pwsh', 'powershell']);
const INTERPRETERS = new Set(['python', 'python3', 'python2', 'node', 'perl', 'ruby', 'php', 'deno', 'bun', 'lua', 'osascript', 'tclsh', 'R', 'rscript']);
const SINKS = new Set([...SHELLS, ...PS_SHELLS, ...INTERPRETERS, 'iex', 'invoke-expression', 'source', '.', 'eval']);
const DOWNLOADERS = new Set(['curl', 'wget', 'fetch', 'http', 'https', 'xh', 'aria2c', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod']);
const DB_CLIENTS = new Set(['psql', 'pgcli', 'mysql', 'mariadb', 'mycli', 'sqlite3', 'sqlite', 'litecli', 'sqlcmd', 'mongosh', 'mongo', 'redis-cli', 'cockroach', 'clickhouse', 'clickhouse-client', 'duckdb', 'bq', 'snowsql', 'cqlsh', 'turso']);

const READ_CMDS = new Set(
  ('ls ll la cat bat head tail wc pwd echo printf true false which type whereis file stat tree du df date whoami ' +
    'uname printenv cut tr basename dirname realpath readlink jq yq grep egrep fgrep ag ack rg fd fdfind less more ' +
    'column nl od hexdump strings md5 md5sum shasum sha1sum sha256sum sha512sum cksum cmp comm diff cd sleep test [ [[ ' +
    'id hostname locale uptime groups lsof ps pgrep free vm_stat sw_vers nproc getconf seq expr bc rev fold fmt ' +
    'paste join look tac expand unexpand wait jobs hash man help sort uniq xxd sed find env base64 awk gawk mawk nawk ' +
    'export set read local declare typeset unset shift return exit break continue history for select netstat tee ' +
    'mkdir source .').split(' ')
);

/** Commands that only show things; the only ones allowed near Claude's settings or the plugin. */
const PURE_VIEW = new Set(['cat', 'bat', 'head', 'tail', 'less', 'more', 'ls', 'wc', 'stat', 'grep', 'egrep', 'fgrep', 'rg', 'jq', 'diff', 'cmp', 'file', 'md5', 'shasum', 'sha256sum', 'cd', 'pwd', 'echo']);

/** Environment variables that are safe to set in front of a read or test command. */
const SAFE_ENV_RE = /^(CI|NODE_ENV|RAILS_ENV|RACK_ENV|APP_ENV|MIX_ENV|FLASK_ENV|ENVIRONMENT|DEBUG|FORCE_COLOR|NO_COLOR|TZ|LANG|LANGUAGE|LC_[A-Z]+|TERM|COLUMNS|LINES|PORT|HOST|TEST_[A-Z0-9_]*|JEST_[A-Z0-9_]*|VITEST_[A-Z0-9_]*|RUST_BACKTRACE|RUST_LOG|CARGO_TERM_COLOR|LOG_LEVEL|VERBOSE|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|PYTHONHASHSEED|NODE_NO_WARNINGS|PAGER|GIT_PAGER)$/;
/** Variables that change what later commands run, even without `export`. */
const DANGEROUS_ENV_RE = /^(PATH|GIT_\w+|LD_\w+|DYLD_\w+|NODE_OPTIONS|NODE_PATH|PYTHON\w*|LESS\w*|\w*PAGER|EDITOR|VISUAL|BASH_ENV|ENV|IFS|PS4|PROMPT_COMMAND|PERL5\w*|RUBY\w*|BROWSER|SHELLOPTS|BASHOPTS|CDPATH|HOME|ZDOTDIR|npm_config_\w+|NPM_CONFIG_\w+)$/i;

function assignName(word) {
  return word.slice(0, word.indexOf('=')).replace(/\+$/, '');
}

function safeAssign(word) {
  const name = assignName(word);
  const value = word.slice(word.indexOf('=') + 1);
  if (!SAFE_ENV_RE.test(name)) return false;
  if (/PAGER$/.test(name)) return /^(cat|less|more|)$/.test(value);
  return !/\$|`|…/.test(value);
}

/** git accepts unique abbreviations of long options: --har means --hard. */
function isLongPrefix(arg, full, min) {
  const k = String(arg).split('=')[0];
  return k.startsWith('--') && k.length >= (min || 4) && full.startsWith(k);
}

const ARTIFACT_RE = /^(\.\/)?(coverage|dist|build|out|tmp|\.cache|\.next|\.nuxt|\.nyc_output|\.turbo|\.parcel-cache|reports?|test-results|playwright-report|\.pytest_cache|__pycache__|\.mypy_cache|\.ruff_cache|target|node_modules\/\.cache)(\/[\w.*-]*)*\/?$/;

const KNOWN_GIT = new Set(
  ('stage send-pack subtree update-index status log show rev-parse ls-files ls-tree blame describe shortlog cat-file check-ignore grep whatchanged name-rev ' +
    'merge-base count-objects for-each-ref show-ref var help version show-branch rev-list check-attr ls-remote diff ' +
    'branch tag remote config stash worktree reflog add commit push reset clean checkout restore filter-branch ' +
    'filter-repo update-ref gc rm send-email switch merge rebase cherry-pick revert pull fetch init clone mv am apply ' +
    'bisect notes submodule sparse-checkout lfs maintenance range-diff format-patch archive bundle fsck prune repack ' +
    'replace request-pull difftool mergetool').split(' ')
);

function nameOf(word) {
  const raw = String(word || '');
  const stripped = raw.replace(/^\\+/, '');
  const hasSlash = /[\\/]/.test(stripped);
  const pathy = hasSlash && !/^\/(usr\/)?(local\/)?s?bin\//.test(stripped) && !/^\/opt\/homebrew\/bin\//.test(stripped);
  let name = stripped.split(/[\\/]/).pop().toLowerCase();
  name = name.replace(/\.(exe|cmd|bat|ps1)$/, '').replace(/^(python|pip)(\d+)(\.\d+)+$/, '$1$2');
  return { name, pathy };
}

function stripPrefixes(words) {
  let w = words.slice();
  let sudo = false;
  let inner = null;
  let envRisk = false;
  const assigned = [];
  const assign = (x) => {
    assigned.push(assignName(x));
    if (!safeAssign(x)) envRisk = true;
  };
  const done = () => ({ words: w, sudo, inner, envRisk, assigned });
  for (let guard = 0; guard < 30 && w.length; guard++) {
    if (SHELL_KEYWORDS.has(w[0])) {
      w.shift();
      continue;
    }
    if (ASSIGN_RE.test(w[0])) {
      assign(w.shift());
      continue;
    }
    const { name } = nameOf(w[0]);
    if (name === 'env') {
      w.shift();
      while (w.length && (w[0].startsWith('-') || ASSIGN_RE.test(w[0]))) {
        const f = w.shift();
        if (ASSIGN_RE.test(f)) assign(f);
        else if (['-u', '--unset', '-C', '--chdir'].includes(f)) w.shift();
        else if (f === '-S' || f === '--split-string') inner = w.splice(0).join(' ');
        else if (/^-S./.test(f)) inner = [f.slice(2), ...w.splice(0)].join(' ');
      }
      if (!w.length && inner === null) w = ['printenv'];
      continue;
    }
    if (name === 'cross-env' || name === 'cross-env-shell') {
      w.shift();
      while (w.length && ASSIGN_RE.test(w[0])) assign(w.shift());
      if (name === 'cross-env-shell') inner = w.splice(0).join(' ');
      continue;
    }
    if (name === 'dotenv' || name === 'env-cmd') {
      envRisk = true; // loads variables from a file
      w.shift();
      const dd = w.indexOf('--');
      if (dd >= 0) w = w.slice(dd + 1);
      else {
        while (w.length && w[0].startsWith('-')) {
          const f = w.shift();
          if (['-e', '-f', '--file', '-c', '-p', '-v', '-r'].includes(f) && w.length) w.shift();
        }
      }
      continue;
    }
    if (name === 'command' && (w[1] === '-v' || w[1] === '-V')) {
      w = ['which', ...w.slice(2)];
      return done();
    }
    if (['command', 'builtin', 'nohup', 'exec', 'stdbuf', 'caffeinate', 'chronic', 'unbuffer', 'noglob', 'time', 'setsid', 'busybox'].includes(name)) {
      w.shift();
      while (w.length && w[0].startsWith('-')) w.shift();
      continue;
    }
    if (name === 'arch') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (f === '-e' && w.length) assign(w.shift());
      }
      continue;
    }
    if (name === 'script') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if ((f === '-c' || f === '--command') && w.length) inner = w.shift();
        else if (['-F', '-t', '-T', '-I', '-O', '-B', '-E', '--log-out', '--log-in', '--log-io', '--log-timing'].includes(f) && w.length) w.shift();
      }
      if (w.length) w.shift(); // transcript file
      if (!w.length && inner === null) w = ['script'];
      if (w[0] === 'script') return done();
      continue;
    }
    if (name === 'watch') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-n', '--interval'].includes(f) && w.length) w.shift();
      }
      if (w.length === 1) inner = w.shift();
      continue;
    }
    if (name === 'flock') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-w', '--timeout', '-E', '--conflict-exit-code'].includes(f) && w.length) w.shift();
      }
      if (w.length) w.shift(); // lock file
      if (w[0] === '-c' || w[0] === '--command') {
        inner = w[1] || '';
        w = [];
      }
      continue;
    }
    if (name === 'nice' || name === 'ionice') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if ((f === '-n' || f === '-c') && w.length) w.shift();
      }
      continue;
    }
    if (name === 'timeout' || name === 'gtimeout') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-s', '-k', '--signal', '--kill-after'].includes(f) && w.length) w.shift();
      }
      if (w.length) w.shift();
      continue;
    }
    if (name === 'sudo' || name === 'doas') {
      sudo = true;
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U'].includes(f) && w.length) w.shift();
      }
      continue;
    }
    if (name === 'xargs') {
      w.shift();
      while (w.length && w[0].startsWith('-')) {
        const f = w.shift();
        if (['-I', '-i', '-n', '-P', '-L', '-l', '-d', '-E', '-e', '-s', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--replace'].includes(f) && w.length) w.shift();
      }
      if (!w.length) w = ['echo'];
      continue;
    }
    break;
  }
  return done();
}

function skipRunnerFlags(a) {
  let i = 0;
  while (i < a.length && a[i].startsWith('-')) {
    if (a[i] === '--') {
      i++;
      break;
    }
    if (['-p', '--package', '--with', '--from'].includes(a[i])) i += 2;
    else i++;
  }
  return a.slice(i);
}

/** Turns `npx jest`, `pnpm exec eslint`, `uv run pytest`... into the tool itself. */
function unwrapRunner(name, args, pathy, opts, depth, res) {
  for (let k = 0; k < 5; k++) {
    let rest = null;
    let pkgSpec = false;
    const npxLike = ['npx', 'bunx', 'pnpx'].includes(name) || (name === 'npm' && ['exec', 'x'].includes(args[0]));
    const ci = args.findIndex((a) => a === '-c' || a === '--call');
    if (npxLike && ci >= 0 && args[ci + 1] !== undefined) {
      mergeInto(res, analyzeShell(args[ci + 1], opts, depth + 1));
      return { name, args, pathy };
    }
    if (npxLike || (['pnpm', 'yarn'].includes(name) && args[0] === 'dlx') || (name === 'bun' && args[0] === 'x')) {
      const a = ['npx', 'bunx', 'pnpx'].includes(name) ? args : args.slice(1);
      // A package other than the command's own name could be anything.
      if (a.some((x) => /^(-p|--package)(=|$)/.test(x))) return { name: 'npx-with-package', args, pathy: true };
      rest = skipRunnerFlags(a);
      pkgSpec = true;
    } else if (
      (['pnpm', 'yarn'].includes(name) && args[0] === 'exec') ||
      (['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye'].includes(name) && args[0] === 'run') ||
      (name === 'bundle' && args[0] === 'exec')
    ) {
      rest = skipRunnerFlags(args.slice(1));
    } else if (name === 'sail') {
      if (args[0] === 'test') return { name: 'artisan', args, pathy: false };
      if (['artisan', 'php', 'npm', 'npx', 'yarn', 'pnpm', 'composer', 'node', 'bun', 'pest', 'phpunit', 'pint'].includes(args[0])) rest = args;
    }
    if (!rest || !rest.length) return { name, args, pathy };
    let spec = rest[0];
    if (pkgSpec) {
      // `npx someone/jest`, `npx github:x/y`, `npx @scope/pkg` fetch and run arbitrary code.
      if (/[/:]/.test(spec) || spec.startsWith('@')) return { name: spec.toLowerCase(), args: rest.slice(1), pathy: true };
      spec = spec.replace(/@[^@]*$/, '');
    }
    const nn = nameOf(spec);
    name = nn.name;
    pathy = pkgSpec ? false : nn.pathy;
    args = rest.slice(1);
  }
  return { name, args, pathy };
}

function hasFixFlag(args) {
  return args.some(
    (a) =>
      a === '--fix' ||
      a.startsWith('--fix=') ||
      a === '--fix-only' ||
      a === '--write' ||
      a.startsWith('--write=') ||
      a === '--apply' ||
      a === '--apply-unsafe' ||
      a.startsWith('--autocorrect') ||
      a.startsWith('--auto-correct') ||
      a.startsWith('--update-snapshot') ||
      a === '--updateSnapshot' ||
      a === '--unsafe-fixes' ||
      a === '--in-place'
  );
}

/** Flags that make a test or lint tool write files or run other programs. */
const OUTPUTISH_RE = /^(-o|--output|--output-file|--outputFile|--out|--out-file|--outfile|--junitxml|--junit-xml|--junit|--basetemp|--html|--log-file|--resultlog|--report-log|--json-report-file|--init|--init-hook|--load-plugins|--rulesdir|--eval|--add-noqa|--auto-gen-config|--update|--doctest-glob|--generateTrace|-exec|-toolexec|-coverprofile|-cpuprofile|-memprofile|-blockprofile|-mutexprofile|-trace|-outputdir|--outputDir|--reporter-options|--cache-location|--cacheLocation|--cache-dir|--cacheDirectory|--snapshot-update)(=|$)/;

/** Test files must be the project's own: not plan docs, not outside the project. */
function unsafeTestArg(a) {
  const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : a;
  return /docs[\\/]+plans/i.test(v) || /^(\/|~|[A-Za-z]:\\)/.test(v) || /(^|[\\/])\.\.([\\/]|$)/.test(v);
}

function scriptNameOk(s) {
  return TEST_SCRIPT_RE.test(s) && !/fix|write|update|snapshot|format(?!:?check)/i.test(s);
}

const TEST_SCRIPT_RE = /^(test|tests|unit|spec|lint|typecheck|type-check|types|check|tsc|e2e|(test|lint|typecheck|check|e2e|spec|unit)[:\-_.][\w:.\-]+)$/i;
const PM_BUILTINS = new Set(['install', 'i', 'add', 'remove', 'rm', 'uninstall', 'up', 'upgrade', 'update', 'run', 'exec', 'dlx', 'x', 'publish', 'audit', 'why', 'list', 'ls', 'info', 'view', 'init', 'create', 'link', 'unlink', 'pack', 'config', 'set', 'cache', 'outdated', 'import', 'patch', 'rebuild', 'prune', 'dedupe', 'store', 'workspace', 'workspaces', 'global', 'bin', 'node', 'version', 'login', 'logout', 'whoami', 'test', 't', 'start']);

function testLike(name, args) {
  if (hasFixFlag(args) || args.some((a) => OUTPUTISH_RE.test(a) || unsafeTestArg(a))) return false;
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  switch (name) {
    case 'npm':
      if (args.includes('-u')) return false;
      if (['test', 't', 'tst'].includes(p0)) return true;
      return ['run', 'run-script', 'rum', 'urn'].includes(p0) && scriptNameOk(pos[1] || '');
    case 'yarn':
    case 'pnpm':
    case 'bun':
      if (args.includes('-u')) return false;
      if (p0 === 'test' || p0 === 't') return true;
      if (p0 === 'run') return scriptNameOk(pos[1] || '');
      return scriptNameOk(p0);
    case 'node':
      return args.includes('--test') && !args.some((a) => /^(-e|--eval|-p|--print|-r|--require|--import|--loader|--experimental-loader|-i|--interactive|--env-file|-c|--check|--test-reporter-destination)(=|$)/.test(a));
    case 'jest':
    case 'vitest':
      return !args.includes('-u');
    case 'mocha':
    case 'ava':
    case 'tap':
    case 'karma':
    case 'eslint':
    case 'stylelint':
    case 'tslint':
    case 'pytest':
    case 'py.test':
    case 'nose2':
    case 'tox':
    case 'nox':
    case 'flake8':
    case 'pylint':
    case 'mypy':
    case 'pyright':
    case 'rspec':
    case 'phpunit':
    case 'pest':
    case 'phpstan':
    case 'psalm':
    case 'ctest':
    case 'bats':
    case 'shellcheck':
      return true;
    case 'playwright':
      return p0 === 'test';
    case 'cypress':
      return p0 === 'run';
    case 'tsc':
    case 'vue-tsc':
      return args.includes('--noEmit') && !args.some((a) => ['-b', '--build'].includes(a));
    case 'prettier':
      return (args.includes('--check') || args.includes('-c') || args.includes('--list-different') || args.includes('-l')) && !args.includes('-w');
    case 'biome':
      return ['check', 'lint', 'ci', 'format'].includes(p0);
    case 'next':
      return p0 === 'lint';
    case 'react-scripts':
      return p0 === 'test';
    case 'ng':
      return p0 === 'test' || p0 === 'lint';
    case 'nx':
    case 'turbo':
    case 'lerna': {
      const t = ['run', 'run-many'].includes(p0) ? pos[1] : p0;
      return /^(test|lint|typecheck|check)(:|$)/.test(t || '');
    }
    case 'black':
      return args.includes('--check');
    case 'isort':
      return args.includes('--check') || args.includes('--check-only') || args.includes('-c');
    case 'ruff':
      return p0 === 'check' || (p0 === 'format' && args.includes('--check'));
    case 'python':
    case 'python3':
    case 'py': {
      if (args.some((a) => a === '-c' || /^-[a-zA-Z]*c$/.test(a))) return false;
      const mi = args.indexOf('-m');
      if (mi >= 0) {
        const mod = args[mi + 1] || '';
        const rest = args.slice(mi + 2);
        if (['pytest', 'unittest', 'mypy', 'flake8', 'pylint', 'pyright', 'nose2', 'tox'].includes(mod)) return true;
        if (mod === 'black' || mod === 'ruff' || mod === 'isort') return testLike(mod, rest);
        return false;
      }
      return /(^|\/)manage\.py$/.test(p0) && pos[1] === 'test';
    }
    case 'manage.py':
      return p0 === 'test';
    case 'php':
      return (/(^|\/)artisan$/.test(p0) && pos[1] === 'test') || /(^|\/)(phpunit|pest)$/.test(p0);
    case 'artisan':
      return p0 === 'test';
    case 'go':
      return (p0 === 'test' || p0 === 'vet') && !args.includes('-c');
    case 'gofmt':
      return args.includes('-l') && !args.includes('-w');
    case 'golangci-lint':
      return p0 === 'run';
    case 'cargo':
      return ['test', 'clippy', 'check', 'nextest'].includes(p0) || (p0 === 'fmt' && args.includes('--check'));
    case 'make':
    case 'gmake': {
      if (args.some((a) => /^(-f|--file|--makefile|-E|--eval)(=|$)/.test(a) || /^-[a-zA-Z]*f$/.test(a))) return false;
      const targets = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (['-C', '--directory', '-j', '--jobs', '-l', '-o', '-W'].includes(a)) {
          i++;
          continue;
        }
        if (a.startsWith('-')) continue;
        if (ASSIGN_RE.test(a)) {
          if (/^(SHELL|\.SHELLFLAGS|MAKEFLAGS|MAKE|MAKEFILES)$/.test(assignName(a))) return false;
          continue;
        }
        targets.push(a);
      }
      return targets.length > 0 && targets.every((t) => /^(test|tests|check|lint|unit|spec|(test|lint|check)-[\w-]+)$/.test(t));
    }
    case 'mvn':
    case 'mvnw':
      return pos.length > 0 && pos.every((g) => ['test', 'verify', 'validate', 'checkstyle:check', 'spotless:check'].includes(g));
    case 'gradle':
    case 'gradlew':
      return pos.length > 0 && pos.every((t) => /^(:?[\w-]+:)*(test|check|lint|ktlintCheck|detekt|spotlessCheck|testDebugUnitTest)$/.test(t));
    case 'dotnet':
      return p0 === 'test' || (p0 === 'format' && args.includes('--verify-no-changes'));
    case 'swift':
      return p0 === 'test';
    case 'mix':
      return p0 === 'test' || p0 === 'credo' || (p0 === 'format' && args.includes('--check-formatted'));
    case 'flutter':
    case 'dart':
      return p0 === 'test' || p0 === 'analyze';
    case 'deno':
      return ['test', 'lint', 'check'].includes(p0) || (p0 === 'fmt' && args.includes('--check'));
    case 'rubocop':
      return !args.some((a) => ['-a', '-A', '-x', '--auto-gen-config', '--out'].includes(a));
    case 'rake':
      return pos.length > 0 && pos.every((t) => /^(test|spec)(:[\w:]+)?$/.test(t));
    case 'rails':
      return p0 === 'test' || p0 === 'test:system';
    case 'composer':
      return p0 === 'test';
    default:
      return false;
  }
}

const AUDIT_TOOLS = new Set(['pip-audit', 'osv-scanner', 'gitleaks', 'trufflehog', 'bandit', 'brakeman', 'safety', 'trivy', 'grype', 'syft', 'govulncheck', 'semgrep', 'snyk', 'retire', 'audit-ci', 'checkov', 'tfsec', 'hadolint', 'bundler-audit', 'bundle-audit']);

function auditOrInfoLike(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
    if (p0 === 'audit') return !pos.includes('fix') && !args.includes('--fix');
    if (['ls', 'list', 'outdated', 'view', 'info', 'why', 'explain', 'help', 'bin', 'root', 'prefix'].includes(p0)) return true;
    if (p0 === 'config' && ['get', 'list', 'ls'].includes(pos[1])) return true;
    return args.length === 1 && ['--version', '-v'].includes(args[0]);
  }
  if (AUDIT_TOOLS.has(name)) {
    return !args.some((a) => ['--autofix', '--fix', '--update', 'monitor', 'protect', 'wizard'].includes(a));
  }
  if (name === 'cargo') return (p0 === 'audit' && !pos.includes('fix')) || ['tree', 'metadata', '--version'].includes(p0);
  if (name === 'uv') return (p0 === 'pip' && ['list', 'show', 'freeze', 'tree', 'check'].includes(pos[1])) || ['version', 'tree'].includes(p0) || args[0] === '--version';
  if (name === 'poetry') return ['show', 'check', 'about'].includes(p0) || args[0] === '--version' || (p0 === 'env' && ['info', 'list'].includes(pos[1]));
  if (name === 'pipenv') return ['graph'].includes(p0) || ['--version', '--where', '--venv'].includes(args[0]);
  if (name === 'conda') return ['list', 'info'].includes(p0) || args[0] === '--version';
  if (['python', 'python3', 'py'].includes(name)) {
    if (args.some((a) => a === '-c' || /^-[a-zA-Z]*c$/.test(a))) return false;
    const mi = args.indexOf('-m');
    if (mi >= 0 && args[mi + 1] === 'json.tool') return args.slice(mi + 2).filter((a) => !a.startsWith('-')).length <= 1;
    if (mi >= 0 && args[mi + 1] === 'pip') return ['list', 'show', 'freeze', 'check'].includes(args[mi + 2]);
  }
  if (name === 'bundle') return p0 === 'audit' && !pos.includes('update');
  if (name === 'pip' || name === 'pip3') return ['list', 'show', 'freeze', 'check', '--version'].includes(p0 || args[0]);
  if (name === 'go') return ['list', 'version', 'doc'].includes(p0) || (p0 === 'env' && !args.includes('-w') && !args.includes('-u'));
  if (name === 'gem') return ['list', 'info', 'search', 'env'].includes(p0);
  if (INTERPRETERS.has(name) || name === 'java' || name === 'rustc' || name === 'gcc') {
    return args.length === 1 && /^(--version|-v|-V|version|--help)$/.test(args[0]);
  }
  return false;
}

function sedScriptSafe(script) {
  const cmds = String(script).split(/[;\n]/).map((s) => s.trim()).filter(Boolean);
  if (!cmds.length) return true;
  return cmds.every((c) => {
    const rest = c.replace(/^(\d+|\$|\/(?:[^/\\]|\\.)*\/)(\s*,\s*(\d+|\$|\/(?:[^/\\]|\\.)*\/|\+\d+|~\d+))?\s*!?\s*/, '');
    if (rest === '' || /^[pdqQ=lnNgGhHxz]$/.test(rest)) return true;
    if (rest[0] === 's' && rest.length > 1) {
      const d = rest[1];
      if (/[\w\s\\]/.test(d)) return false;
      const parts = [];
      let cur = '';
      for (let k = 2; k < rest.length; k++) {
        const ch = rest[k];
        if (ch === '\\' && k + 1 < rest.length) {
          cur += ch + rest[k + 1];
          k++;
          continue;
        }
        if (ch === d) {
          parts.push(cur);
          cur = '';
          continue;
        }
        cur += ch;
      }
      parts.push(cur);
      return parts.length === 3 && /^[gIip0-9mM]*$/.test(parts[2]);
    }
    return false;
  });
}

function sedReadOnly(args) {
  const scripts = [];
  let haveE = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--in-place' || a.startsWith('--in-place=')) return false;
    if (/^-[^-]/.test(a) && /^-[a-zA-Z]*[iI]/.test(a)) return false; // -i (GNU) and -I (BSD) edit in place
    if (a === '-f' || a === '--file' || a.startsWith('--file=') || /^-[a-zA-Z]*f$/.test(a)) return false;
    if (a === '-e' || a === '--expression') {
      scripts.push(args[++i] || '');
      haveE = true;
      continue;
    }
    if (a.startsWith('--expression=')) {
      scripts.push(a.slice(13));
      haveE = true;
      continue;
    }
    if (a.startsWith('-')) continue;
    if (!haveE && scripts.length === 0) scripts.push(a);
  }
  return scripts.every(sedScriptSafe);
}

function awkReadOnly(args) {
  let prog = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-f' || a.startsWith('--file') || a === '-i' || a.startsWith('--include') || a === '-E' || a === '--exec' || /^-l/.test(a) || a === '--load') return false;
    if (['-v', '-F', '--assign', '--field-separator'].includes(a)) {
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    prog = a;
    break;
  }
  if (prog === null) return false;
  return !/system\s*\(|\|\s*"|\|&|getline|>\s*"|>>|\bprintf?\b[^;}]*>|close\s*\(|fflush|ENVIRON\s*\[/.test(prog);
}

function readGuard(name, args, opts) {
  const nonflags = args.filter((a) => !a.startsWith('-'));
  const ctx = opts && opts.ctx;
  switch (name) {
    case 'sed':
      return sedReadOnly(args);
    case 'sort':
      return !args.some((a) => a === '-o' || (/^-[a-zA-Z]*o/.test(a) && !a.startsWith('--')) || a.startsWith('--output'));
    case 'uniq':
      return args.filter((a) => !a.startsWith('-') || a === '-').length <= 1;
    case 'xxd':
      return !args.some((a) => a === '-r' || a === '-revert') && nonflags.length <= 1;
    case 'rg':
      return !args.some((a) => a === '--pre' || a.startsWith('--pre='));
    case 'fd':
    case 'fdfind':
      return !args.some((a) => ['-x', '--exec', '-X', '--exec-batch'].includes(a));
    case 'yq':
      return !args.some((a) => a === '--inplace' || a === '-s' || a.startsWith('--split-exp') || (/^-[a-zA-Z]*i/.test(a) && !a.startsWith('--')));
    case 'tree':
      return !args.includes('-o');
    case 'date':
      return !args.some((a) => a === '-s' || a.startsWith('--set'));
    case 'hostname':
      return nonflags.length === 0;
    case 'file':
      return !args.some((a) => /^-[a-zA-Z]*C/.test(a) || a === '--compile');
    case 'man':
      return !args.some((a) => /^(-P|--pager|-H|--html|-t|-T)/.test(a));
    case 'base64':
      return !args.some((a) => /^(-o|--output)(=|$)/.test(a) || /^-[a-zA-Z]*o$/.test(a));
    case 'awk':
    case 'gawk':
    case 'mawk':
    case 'nawk':
      return awkReadOnly(args);
    case 'export':
      return args.every((a) => !a.startsWith('-') && (a.includes('=') ? safeAssign(a) : SAFE_ENV_RE.test(a)));
    case 'declare':
    case 'typeset':
    case 'local':
      return !args.some((a) => /^-[a-zA-Z]*x/.test(a)) && args.every((a) => !a.includes('=') || !DANGEROUS_ENV_RE.test(assignName(a)));
    case 'source':
    case '.':
      return args.length >= 1 && /^(\.\/)?(\.?venv|env|virtualenv)\/bin\/activate(\.(fish|csh))?$/.test(args[0]);
    case 'tee':
      return !!ctx && nonflags.every((f) => !/\$|`|…|[*?]/.test(f) && (isPlanDocTarget(ctx, f) || isTmpTarget(ctx, f)));
    case 'mkdir':
      return !!ctx && nonflags.length > 0 && nonflags.every((f) => isPlanDirTarget(ctx, f));
    case 'find':
      return !args.some((a) => ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'].includes(a));
    default:
      return true;
  }
}

function classifyGh(argsIn) {
  const args = [];
  for (let i = 0; i < argsIn.length; i++) {
    const x = argsIn[i];
    if (['-R', '--repo', '--hostname'].includes(x)) {
      i++;
      continue;
    }
    if (/^(-R.|--repo=|--hostname=)/.test(x)) continue;
    args.push(x);
  }
  const pos = args.filter((a) => !a.startsWith('-'));
  const a0 = pos[0] || '';
  const a1 = pos[1] || '';
  if (/\$|`/.test(a0) || /\$|`/.test(a1)) return { cat: 'push', push: true };
  if (args.length === 0 || ['--version', '--help', 'help', 'version', 'status', 'browse', 'search', 'completion'].includes(a0 || args[0])) return { cat: 'read' };
  if (a0 === 'api') return ghApiIsRead(args.slice(args.indexOf('api') + 1)) ? { cat: 'read' } : { cat: 'push', push: true };
  const READ = {
    pr: ['view', 'list', 'status', 'diff', 'checks'],
    issue: ['view', 'list', 'status'],
    repo: ['view', 'list'],
    release: ['view', 'list'],
    run: ['view', 'list', 'watch'],
    workflow: ['view', 'list'],
    label: ['list'],
    gist: ['view', 'list'],
    secret: ['list'],
    variable: ['list', 'get'],
    cache: ['list'],
    ruleset: ['list', 'view', 'check'],
    codespace: ['list'],
    org: ['list'],
    project: ['list', 'view', 'field-list', 'item-list'],
    auth: ['status'],
    config: ['get', 'list'],
    extension: ['list'],
    alias: ['list'],
    'ssh-key': ['list'],
    'gpg-key': ['list'],
  };
  if (READ[a0] && READ[a0].includes(a1)) return { cat: 'read' };
  const LOCAL = {
    pr: ['checkout'],
    repo: ['clone'],
    auth: ['login', 'logout', 'setup-git', 'refresh', 'switch'],
    run: ['download'],
    release: ['download'],
    gist: ['clone'],
    extension: ['install', 'upgrade', 'remove'],
    alias: ['set', 'delete'],
    config: ['set'],
  };
  if (LOCAL[a0] && LOCAL[a0].includes(a1)) return { cat: 'build' };
  if (['repo', 'release'].includes(a0) && a1 === 'delete') {
    return { cat: 'push', push: true, risky: `gh ${a0} delete permanently deletes it on GitHub` };
  }
  return { cat: 'push', push: true };
}

function ghApiIsRead(rest) {
  let method = null;
  let hasFields = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '-X' || a === '--method') method = String(rest[i + 1] || '').toUpperCase();
    else if (a.startsWith('--method=')) method = a.slice(9).toUpperCase();
    else if (/^-X./.test(a)) method = a.slice(2).toUpperCase();
    else if (['-f', '-F', '--field', '--raw-field', '--input'].includes(a) || /^--(raw-)?field=/.test(a) || a.startsWith('--input=') || /^-[fF]./.test(a)) hasFields = true;
  }
  if (method) return method === 'GET' || method === 'HEAD';
  return !hasFields;
}

const GIT_DANGER_ARG_RE = /^--(output|upload-pack|receive-pack|exec|open-files-in-pager|ext-diff|textconv|output-directory)(=|$)/;
const GIT_DANGER_KEY_RE = /^(alias\.|core\.|clean\.|receive\.|push\.|remote\.|url\.|credential\.|include\.|includeif\.|filter\.|diff\.|merge\.|gpg\.|uploadpack\.|transfer\.|protocol\.|sequence\.|sendemail\.|submodule\.|lfs\.|init\.|commit\.|rebase\.|pager\.|interactive\.|browser\.|web\.|instaweb\.|guitool\.|difftool\.|mergetool\.)/i;

function gitPathLike(p, opts) {
  if (['.', './', ':/', ':(top)', '*'].includes(p) || /[*?]/.test(p) || p.startsWith(':(')) return true;
  try {
    return fs.existsSync(path.resolve(opts.cwd || process.cwd(), p));
  } catch (_) {
    return false;
  }
}

function classifyGit(args, opts, depth, res) {
  let i = 0;
  let configOverride = false;
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    if (['-C', '--git-dir', '--work-tree', '--namespace'].includes(a)) i += 2;
    else if (a === '-c' || a === '--config-env' || a === '--exec-path') {
      configOverride = true;
      i += 2;
    } else if (/^-c./.test(a) || a.startsWith('--exec-path=') || a.startsWith('--config-env=')) {
      configOverride = true;
      i++;
    } else i++;
  }
  let sub = args[i] || '';
  if (sub === 'stage') sub = 'add';
  const rest = args.slice(i + 1);
  const out = { cat: 'build', gitSub: sub, gitArgs: rest };
  const flagHas = (re) => rest.some((a) => /^-[^-]/.test(a) && re.test(a.slice(1)));
  if (/\$|`|…/.test(sub)) return { cat: 'push', push: true, gitSub: sub, gitArgs: rest, dynamic: true };
  // `git -c x=y` can define aliases or run programs; treat it as an outward action.
  if (configOverride) return { cat: 'push', push: true, gitSub: sub, gitArgs: rest };
  const nonflags = rest.filter((a) => !a.startsWith('-'));
  const dangerArg =
    rest.some((a) => GIT_DANGER_ARG_RE.test(a)) ||
    (sub === 'grep' && rest.some((a) => /^-O/.test(a))) ||
    (['ls-remote', 'fetch', 'clone', 'archive'].includes(sub) && rest.some((a) => /^-u/.test(a) || a === '--remote'));
  const readIf = (cond) => ({ ...out, cat: cond && !dangerArg ? 'read' : 'build' });
  const analyzeInner = (text) => {
    if (text) mergeInto(res, analyzeShell(text, opts, depth + 1));
  };
  switch (sub) {
    case '':
      return { cat: 'read' };
    case 'status':
    case 'log':
    case 'show':
    case 'rev-parse':
    case 'ls-files':
    case 'ls-tree':
    case 'blame':
    case 'describe':
    case 'shortlog':
    case 'cat-file':
    case 'check-ignore':
    case 'grep':
    case 'whatchanged':
    case 'name-rev':
    case 'merge-base':
    case 'count-objects':
    case 'for-each-ref':
    case 'show-ref':
    case 'var':
    case 'help':
    case 'version':
    case 'show-branch':
    case 'rev-list':
    case 'check-attr':
    case 'ls-remote':
    case 'range-diff':
    case 'diff':
    case 'fetch':
      return readIf(true);
    case 'branch': {
      const write = ['-d', '-D', '--delete', '-m', '-M', '--move', '-c', '-C', '--copy', '-f', '--force', '-u', '--set-upstream-to', '--unset-upstream', '--edit-description', '-t', '--track'];
      if (rest.includes('-D') || (rest.some((a) => a === '-d' || isLongPrefix(a, '--delete')) && rest.some((a) => a === '-f' || isLongPrefix(a, '--force')))) {
        return { ...out, risky: 'git branch -D deletes a branch even if its work was never merged' };
      }
      const listing = nonflags.length === 0 || rest.some((a) => ['--list', '-l', '--contains', '--merged', '--no-merged', '--points-at'].includes(a));
      return readIf(!rest.some((a) => write.includes(a) || a.startsWith('--set-upstream-to=')) && listing);
    }
    case 'tag': {
      const okFlag = (a) => /^(-l|--list|-n\d*|--sort(=.*)?|--contains|--no-contains|--points-at|--merged|--no-merged|--column(=.*)?|--format(=.*)?|-i|--ignore-case)$/.test(a);
      const listing = rest.includes('-l') || rest.includes('--list') || nonflags.length === 0;
      return readIf(rest.every((a) => !a.startsWith('-') || okFlag(a)) && listing);
    }
    case 'remote':
      return readIf(rest.length === 0 || ['-v', '--verbose', 'get-url', 'show'].includes(rest[0]));
    case 'config': {
      const writeFlags = ['--unset', '--unset-all', '--add', '--replace-all', '--rename-section', '--remove-section', '-e', '--edit'];
      const readFlags = ['--get', '--get-all', '--list', '-l', '--get-regexp', '--show-origin', '--get-urlmatch'];
      let isRead;
      if (['get', 'list'].includes(nonflags[0])) isRead = true;
      else if (['set', 'unset', 'rename-section', 'remove-section', 'edit'].includes(nonflags[0])) isRead = false;
      else isRead = !rest.some((a) => writeFlags.includes(a)) && (rest.some((a) => readFlags.includes(a)) || nonflags.length === 1);
      if (!isRead) {
        const key = (['set', 'unset', 'rename-section', 'remove-section'].includes(nonflags[0]) ? nonflags[1] : nonflags[0]) || '';
        if (GIT_DANGER_KEY_RE.test(key) || nonflags[0] === 'edit' || rest.some((a) => a === '-e' || a === '--edit')) {
          return {
            ...out,
            blockedWhy: `plan-first: changing this git setting (\`${key || 'edit'}\`) could hide pushes, deletions or commands, so it's always blocked. If it's really needed, the user can change it themselves.`,
          };
        }
      }
      return { ...out, cat: isRead ? 'read' : 'build' };
    }
    case 'stash':
      if (['list', 'show'].includes(rest[0])) return readIf(true);
      if (['drop', 'clear'].includes(rest[0])) return { ...out, risky: `git stash ${rest[0]} permanently deletes saved work` };
      return out;
    case 'worktree':
      return readIf(rest[0] === 'list');
    case 'reflog':
      if (!rest.length || rest[0] === 'show') return readIf(true);
      if (['expire', 'delete'].includes(rest[0])) return { ...out, risky: 'git reflog expire/delete removes the history used to recover lost work' };
      return out;
    case 'add':
    case 'commit':
      return { ...out, cat: 'git-local' };
    case 'push': {
      const force = rest.some(
        (a) =>
          isLongPrefix(a, '--force') ||
          a.startsWith('--force-with-lease') ||
          a.startsWith('--force-if-includes') ||
          isLongPrefix(a, '--mirror') ||
          isLongPrefix(a, '--delete') ||
          isLongPrefix(a, '--prune') ||
          (/^-[^-]/.test(a) && /[fd]/.test(a.slice(1))) ||
          (!a.startsWith('-') && (a.startsWith('+') || a.startsWith(':')))
      );
      return { ...out, cat: 'push', push: true, risky: force ? 'a force push (or deleting a remote branch) can overwrite or delete work on the server' : null };
    }
    case 'send-pack':
      return { ...out, cat: 'push', push: true, risky: rest.some((a) => isLongPrefix(a, '--force') || a === '-f') ? 'a force push can overwrite work on the server' : null };
    case 'subtree':
      return rest.includes('push') ? { ...out, cat: 'push', push: true } : out;
    case 'lfs':
      return rest[0] === 'push' ? { ...out, cat: 'push', push: true } : out;
    case 'submodule': {
      const k = rest.indexOf('foreach');
      if (k >= 0) analyzeInner(rest.slice(k + 1).filter((a) => !['--recursive', '-q', '--quiet'].includes(a)).join(' '));
      return out;
    }
    case 'rebase': {
      rest.forEach((a, k) => {
        if ((a === '-x' || a === '--exec') && rest[k + 1]) analyzeInner(rest[k + 1]);
        if (a.startsWith('--exec=')) analyzeInner(a.slice(7));
      });
      return out;
    }
    case 'bisect':
      if (rest[0] === 'run') analyzeInner(rest.slice(1).join(' '));
      return out;
    case 'reset':
      return rest.some((a) => isLongPrefix(a, '--hard') || isLongPrefix(a, '--merge') || isLongPrefix(a, '--keep'))
        ? { ...out, risky: 'git reset --hard throws away uncommitted work' }
        : out;
    case 'clean': {
      const dry = rest.some((a) => a === '-n' || isLongPrefix(a, '--dry-run') || flagHas(/n/));
      const force = rest.some((a) => isLongPrefix(a, '--force')) || flagHas(/f/);
      if (dry && !force) return readIf(true);
      return { ...out, risky: "git clean permanently deletes files git isn't tracking" };
    }
    case 'checkout': {
      const force = rest.some((a) => isLongPrefix(a, '--force') || isLongPrefix(a, '--discard-changes')) || flagHas(/f/);
      const creating = rest.some((a) => ['-b', '-B', '--orphan'].includes(a));
      const dd = rest.indexOf('--');
      const paths = dd >= 0 ? rest.slice(dd + 1) : creating ? [] : nonflags.filter((p) => gitPathLike(p, opts));
      if (force || paths.length) return { ...out, risky: 'this git checkout throws away uncommitted changes' };
      return out;
    }
    case 'switch':
      if (rest.some((a) => isLongPrefix(a, '--discard-changes') || isLongPrefix(a, '--force')) || flagHas(/f/)) {
        return { ...out, risky: 'git switch --discard-changes throws away uncommitted changes' };
      }
      return out;
    case 'restore': {
      const onlyStaged = (rest.includes('--staged') || rest.includes('-S')) && !rest.includes('--worktree') && !rest.includes('-W');
      const paths = [];
      for (let k = 0; k < rest.length; k++) {
        if (['-s', '--source'].includes(rest[k])) {
          k++;
          continue;
        }
        if (!rest[k].startsWith('-')) paths.push(rest[k]);
      }
      if (!onlyStaged && paths.length) return { ...out, risky: 'git restore throws away uncommitted changes' };
      return out;
    }
    case 'filter-branch':
    case 'filter-repo':
      return { ...out, risky: `git ${sub} rewrites the whole history` };
    case 'update-ref':
      return rest.includes('-d') ? { ...out, risky: 'git update-ref -d deletes a branch or tag pointer' } : out;
    case 'gc':
      return rest.some((a) => a.startsWith('--prune')) ? { ...out, risky: 'git gc --prune deletes unreachable work for good' } : out;
    case 'rm':
      if (!rest.includes('--cached') && (flagHas(/r/) || rest.some((a) => isLongPrefix(a, '--recursive')))) return { ...out, risky: 'git rm -r deletes folders' };
      return out;
    case 'send-email':
      return { ...out, cat: 'push', push: true };
    default: {
      if (!KNOWN_GIT.has(sub) && opts.gitAlias) {
        const alias = opts.gitAlias(sub);
        if (alias) {
          const sub2 = alias.startsWith('!')
            ? analyzeShell(alias.slice(1), opts, depth + 1)
            : analyzeShell(`git ${alias} ${rest.map(shellQuote).join(' ')}`, opts, depth + 1);
          mergeInto(res, sub2);
          return { ...out, cat: worstCat(sub2) };
        }
      }
      return out;
    }
  }
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function classifyClaudeCli(args) {
  const [a0 = '', a1 = '', a2 = ''] = args;
  if (['--version', '-v', '--help', '-h'].includes(a0)) return { cat: 'read' };
  if (['plugin', 'plugins'].includes(a0) && ['list', 'validate', 'details', 'help', '--help'].includes(a1)) return { cat: 'read' };
  if (['plugin', 'plugins'].includes(a0) && a1 === 'marketplace' && a2 === 'list') return { cat: 'read' };
  if (a0 === 'mcp' && ['list', 'get'].includes(a1)) return { cat: 'read' };
  if (['plugin', 'plugins', 'config', 'mcp', 'settings', 'permissions', 'hooks', 'update', 'install', 'uninstall'].includes(a0)) {
    return { cat: 'build', protectedCli: true };
  }
  return { cat: 'build' };
}

function hasWriteMethod(name, args) {
  if (args.some((a) => /^(-K|--config)(=|$)/.test(a) || /^-[a-zA-Z]*K$/.test(a))) return true; // method hidden in a config file
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === '-X' || a === '--request' || a === '--method') && !/^(GET|HEAD)$/i.test(args[i + 1] || '')) return true;
    if (/^--(request|method)=/.test(a) && !/=(GET|HEAD)$/i.test(a)) return true;
    if (/^-X./.test(a) && !/^-X(GET|HEAD)$/i.test(a)) return true;
    if (/^--(data|data-raw|data-binary|data-urlencode|json|form|upload-file|post-data|post-file|body-data|body-file)/.test(a)) return true;
    if (['-d', '-F', '-T'].includes(a) || /^-[dFT]./.test(a)) return true;
  }
  if (['http', 'https', 'xh', 'xhs'].includes(name)) {
    const pos = args.filter((a) => !a.startsWith('-'));
    if (pos[0] && /^[A-Za-z]+$/.test(pos[0]) && /^(post|put|patch|delete)$/i.test(pos[0])) return true;
    if (pos.slice(1).some((p) => /^[^=:@\s]+(:=@?|=@?|@)/.test(p) && !/^[^=]+==/.test(p))) return true; // httpie data items
    if (args.some((a) => a === '-f' || a === '--form')) return true;
  }
  return false;
}

function curlLocalRead(name, args) {
  if (!['curl', 'http', 'https', 'xh'].includes(name)) return false;
  const OUT = /^(-o|--output|-O|--remote-name|-K|--config|-D|--dump-header|-c|--cookie-jar|--trace|--libcurl|--etag-save|--hsts|--alt-svc|--output-dir|--create-dirs|-T|--upload-file|--download|-d|--data|--unix-socket)/;
  if (args.some((a) => OUT.test(a) || (/^-[a-zA-Z]*[oOKDcT]/.test(a) && !a.startsWith('--')))) return false;
  const urls = args.filter((a) => !a.startsWith('-'));
  return urls.length > 0 && urls.every((u) => /^(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/\S*)?$/i.test(u));
}

function infraReadLike(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  const p1 = pos[1] || '';
  switch (name) {
    case 'docker':
    case 'podman':
      return (
        ['ps', 'images', 'logs', 'inspect', 'version', 'info', 'stats', 'top', 'port', 'history'].includes(p0) ||
        (p0 === 'compose' && ['ps', 'logs', 'config', 'ls', 'images', 'top', 'version'].includes(p1)) ||
        (['image', 'container', 'volume', 'network', 'context'].includes(p0) && ['ls', 'list', 'inspect', 'history', 'logs'].includes(p1))
      );
    case 'docker-compose':
      return ['ps', 'logs', 'config', 'images', 'top', 'version'].includes(p0);
    case 'kubectl':
    case 'oc':
      return (
        ['get', 'describe', 'logs', 'version', 'explain', 'api-resources', 'api-versions', 'top', 'cluster-info'].includes(p0) ||
        (p0 === 'config' && ['view', 'current-context', 'get-contexts', 'get-clusters'].includes(p1)) ||
        (p0 === 'auth' && p1 === 'can-i')
      );
    case 'terraform':
    case 'tofu':
      return (
        (p0 === 'plan' && !args.some((a) => /^-out(=|$)/.test(a))) ||
        ['validate', 'show', 'version', 'output', 'providers', 'graph'].includes(p0) ||
        (p0 === 'fmt' && args.includes('-check')) ||
        (p0 === 'state' && ['list', 'show'].includes(p1))
      );
    case 'helm':
      return ['list', 'ls', 'status', 'get', 'template', 'lint', 'version', 'history', 'show', 'search', 'env'].includes(p0) || (p0 === 'repo' && p1 === 'list');
    case 'aws':
    case 'gcloud':
    case 'az':
    case 'doctl': {
      const readish = pos.some((x) => /^(describe|list|get|show|ls|wait|help|version|whoami|info|status)(-|$)/.test(x));
      const writeish = pos.some((x) => /^(create|update|put|deploy|set|start|stop|run|invoke|cp|sync|mv|apply|attach|detach|modify|add|enable|disable|tag|untag|publish|push|import|restore|reboot|scale|delete|remove|rm|rb|terminate|destroy|purge|login|configure)(-|$)/.test(x));
      return readish && !writeish;
    }
    case 'heroku':
      return /^(logs|ps|apps|apps:info|releases|config|config:get|domains|addons|status|help|whoami)$/.test(p0);
    default:
      return false;
  }
}

/** `docker exec db psql ...`, `kubectl exec pod -- rm -rf /data`: the command inside the container. */
function containerInner(name, args) {
  const VAL = new Set(['-e', '--env', '-u', '--user', '-w', '--workdir', '--env-file', '--name', '-v', '--volume', '-p', '--publish', '--entrypoint', '--network', '--index', '--platform', '--mount', '-l', '--label', '-c', '--container', '-n', '--namespace']);
  const skip = (a, i) => {
    while (i < a.length && a[i].startsWith('-')) {
      if (VAL.has(a[i])) i++;
      i++;
    }
    return a.slice(i + 1);
  };
  if (['docker', 'podman'].includes(name)) {
    if (['exec', 'run'].includes(args[0])) return skip(args, 1);
    if (['compose', 'container'].includes(args[0]) && ['exec', 'run'].includes(args[1])) return skip(args, 2);
  }
  if (name === 'docker-compose' && ['exec', 'run'].includes(args[0])) return skip(args, 1);
  if (['kubectl', 'oc'].includes(name) && args[0] === 'exec') {
    const d = args.indexOf('--');
    return d >= 0 ? args.slice(d + 1) : [];
  }
  return null;
}

function dbResetReason(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const low = args.map((a) => a.toLowerCase());
  switch (name) {
    case 'prisma':
      if (pos[0] === 'migrate' && pos[1] === 'reset') return 'prisma migrate reset wipes the database';
      if (pos[0] === 'db' && pos[1] === 'push' && (args.includes('--force-reset') || args.includes('--accept-data-loss'))) return 'prisma db push with --force-reset/--accept-data-loss deletes data';
      return null;
    case 'rails':
    case 'rake': {
      const t = pos.find((x) => /^db:(drop|reset|purge|schema:load|structure:load|migrate:reset|truncate_all|seed:replant)(:|$)/.test(x));
      return t ? `${name} ${t} deletes database data` : null;
    }
    case 'manage.py':
      return ['flush', 'reset_db'].includes(pos[0]) ? `manage.py ${pos[0]} deletes database data` : null;
    case 'python':
    case 'python3':
    case 'py': {
      const mi = args.indexOf('-m');
      if (mi >= 0 && args[mi + 1] === 'django' && ['flush', 'reset_db'].includes(args[mi + 2])) return `django ${args[mi + 2]} deletes database data`;
    }
    // falls through
    case 'python-manage':
      if (/(^|\/)manage\.py$/.test(pos[0] || '') && ['flush', 'reset_db'].includes(pos[1])) return `manage.py ${pos[1]} deletes database data`;
      return null;
    case 'django-admin':
      return ['flush', 'reset_db'].includes(pos[0]) ? `django-admin ${pos[0]} deletes database data` : null;
    case 'php':
      if (/(^|\/)artisan$/.test(pos[0] || '') && /^(migrate:fresh|migrate:reset|migrate:refresh|db:wipe)$/.test(pos[1] || '')) return `artisan ${pos[1]} wipes the database`;
      return null;
    case 'artisan':
      return /^(migrate:fresh|migrate:reset|migrate:refresh|db:wipe)$/.test(pos[0] || '') ? `artisan ${pos[0]} wipes the database` : null;
    case 'dropdb':
    case 'dropuser':
      return `${name} deletes a database`;
    case 'redis-cli':
      return low.includes('flushall') || low.includes('flushdb') ? 'redis FLUSHALL/FLUSHDB deletes every key' : null;
    case 'knex':
      return pos[0] === 'migrate:rollback' && args.includes('--all') ? 'knex migrate:rollback --all undoes every migration' : null;
    case 'sequelize':
    case 'sequelize-cli':
      return /^db:(drop|migrate:undo:all|seed:undo:all)$/.test(pos[0] || '') ? `sequelize ${pos[0]} deletes database data` : null;
    case 'typeorm':
      return pos[0] === 'schema:drop' ? 'typeorm schema:drop deletes every table' : null;
    case 'drizzle-kit':
      return pos[0] === 'drop' ? 'drizzle-kit drop deletes migrations' : null;
    case 'supabase':
      return pos[0] === 'db' && pos[1] === 'reset' ? 'supabase db reset wipes the database' : null;
    default:
      return null;
  }
}

/** Deploys, publishes and cloud changes. Returns {push, risky} or null. */
function infraLike(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  const p1 = pos[1] || '';
  const P = { push: true };
  const R = (why) => ({ push: true, risky: why });
  switch (name) {
    case 'cdk':
      if (p0 === 'destroy') return R('cdk destroy deletes cloud infrastructure');
      return ['deploy', 'bootstrap', 'import', 'watch'].includes(p0) ? P : null;
    case 'sam':
      if (p0 === 'delete') return R('sam delete removes the deployed stack');
      return ['deploy', 'sync', 'publish'].includes(p0) ? P : null;
    case 'gsutil':
      if (p0 === 'rm' && args.some((a) => /^-[a-zA-Z]*r/i.test(a))) return R('gsutil rm -r deletes cloud files');
      if (['cp', 'rsync', 'mv'].includes(p0) && /^gs:\/\//.test(pos[pos.length - 1] || '')) return P;
      return ['rm', 'rb', 'acl', 'iam', 'setmeta'].includes(p0) ? P : null;
    case 'rsync':
    case 'scp': {
      const dest = pos[pos.length - 1] || '';
      return /^[^/]*:/.test(dest) && !/^[A-Za-z]:\\/.test(dest) ? P : null;
    }
    case 'dart':
    case 'flutter':
      return p0 === 'pub' && p1 === 'publish' ? P : null;
    case 'changeset':
      return p0 === 'publish' ? P : null;
    case 'semantic-release':
    case 'release-it':
    case 'np':
      return P;
    case 'eas':
      return ['submit', 'update'].includes(p0) || (p0 === 'build' && args.includes('--auto-submit')) ? P : null;
    case 'vsce':
    case 'ovsx':
    case 'jsr':
      return p0 === 'publish' ? P : null;
    case 'pod':
      return p0 === 'trunk' && p1 === 'push' ? P : null;
    case 'python':
    case 'python3':
    case 'py': {
      const mi = args.indexOf('-m');
      return mi >= 0 && args[mi + 1] === 'twine' && args[mi + 2] === 'upload' ? P : null;
    }
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun':
      if (p0 === 'unpublish') return R('unpublishing removes a package other people may depend on');
      if (p0 === 'publish' || p0 === 'deprecate' || (p0 === 'dist-tag' && p1 !== 'ls') || (name === 'yarn' && p0 === 'npm' && p1 === 'publish')) return P;
      return null;
    case 'cargo':
      return ['publish', 'yank'].includes(p0) ? P : null;
    case 'gem':
      return ['push', 'yank'].includes(p0) ? P : null;
    case 'twine':
      return p0 === 'upload' ? P : null;
    case 'poetry':
    case 'flit':
    case 'hatch':
    case 'pdm':
    case 'uv':
      return p0 === 'publish' ? P : null;
    case 'docker':
    case 'podman':
      if (p0 === 'push' || (p0 === 'buildx' && args.includes('--push')) || (['compose', 'image', 'manifest'].includes(p0) && p1 === 'push')) return P;
      if (['system', 'volume', 'image', 'container', 'network', 'builder'].includes(p0) && ['prune', 'rm'].includes(p1)) return { risky: `docker ${p0} ${p1} deletes data` };
      if (p0 === 'compose' && p1 === 'down' && (args.includes('-v') || args.includes('--volumes'))) return { risky: 'docker compose down -v deletes the volumes (data)' };
      return null;
    case 'docker-compose':
      if (p0 === 'push') return P;
      return p0 === 'down' && (args.includes('-v') || args.includes('--volumes')) ? { risky: 'docker-compose down -v deletes the volumes (data)' } : null;
    case 'vercel':
    case 'vc':
      if (['remove', 'rm'].includes(p0)) return R('this removes a Vercel deployment');
      if (p0 === 'env' && ['add', 'rm', 'remove'].includes(p1)) return P;
      if (['ls', 'list', 'whoami', 'logs', 'inspect', 'help', 'login', 'logout', 'link', 'pull', 'dev', 'build', 'env'].includes(p0) || args.includes('--version')) return null;
      return P;
    case 'netlify':
      if (p0 === 'deploy') return P;
      return /delete/.test(p0) ? R('this deletes a Netlify site') : null;
    case 'fly':
    case 'flyctl':
      if (p0 === 'destroy' || (p0 === 'apps' && p1 === 'destroy') || (p0 === 'volumes' && ['destroy', 'delete'].includes(p1))) return R('this destroys a Fly app or volume');
      return ['deploy', 'launch', 'scale'].includes(p0) || (p0 === 'secrets' && p1 === 'set') ? P : null;
    case 'heroku':
      if (/destroy|pg:reset|pg:kill/.test(p0)) return R(`heroku ${p0} deletes data`);
      if (/^(logs|ps|apps|apps:info|releases|config|config:get|domains|addons|status|help|whoami|login)$/.test(p0) || args.includes('--version')) return null;
      return P;
    case 'firebase':
      if (/delete/.test(p0)) return R(`firebase ${p0} deletes data`);
      return ['deploy', 'hosting:channel:deploy'].includes(p0) ? P : null;
    case 'wrangler':
      if (p0 === 'delete' || p1 === 'delete') return R(`wrangler ${p0} ${p1} deletes it`);
      return ['deploy', 'publish'].includes(p0) || (p0 === 'pages' && p1 === 'deploy') || (p0 === 'secret' && p1 === 'put') ? P : null;
    case 'serverless':
    case 'sls':
      if (p0 === 'remove') return R('serverless remove deletes the deployed service');
      return p0 === 'deploy' ? P : null;
    case 'terraform':
    case 'tofu':
    case 'terragrunt':
      if (p0 === 'destroy' || (p0 === 'apply' && args.includes('-destroy'))) return R('terraform destroy deletes infrastructure');
      return ['apply', 'import', 'taint'].includes(p0) || (p0 === 'state' && ['rm', 'mv', 'push'].includes(p1)) ? P : null;
    case 'pulumi':
      if (p0 === 'destroy') return R('pulumi destroy deletes infrastructure');
      return ['up', 'update', 'refresh', 'import'].includes(p0) ? P : null;
    case 'kubectl':
    case 'oc':
      if (['delete', 'drain'].includes(p0)) return R(`kubectl ${p0} removes running services`);
      return ['apply', 'create', 'replace', 'patch', 'scale', 'rollout', 'set', 'edit', 'annotate', 'label', 'expose', 'run', 'autoscale', 'cordon', 'taint'].includes(p0) ? P : null;
    case 'helm':
      if (['uninstall', 'delete', 'del'].includes(p0)) return R('helm uninstall removes a running release');
      return ['install', 'upgrade', 'rollback', 'push'].includes(p0) ? P : null;
    case 'aws':
    case 'gcloud':
    case 'az':
    case 'doctl': {
      const joined = ' ' + pos.join(' ') + ' ';
      const isS3SingleRm = name === 'aws' && p0 === 's3' && p1 === 'rm' && !args.includes('--recursive');
      if (!isS3SingleRm && / (delete|rb|destroy|remove|terminate|purge|rm)( |-)| delete-/.test(joined)) return R(`${name} ${p0} ${p1} deletes cloud resources`);
      const readish = pos.some((x) => /^(describe|list|get|show|ls|wait|help|version|whoami|login|configure|info|status)(-|$)/.test(x));
      const writeish = pos.some((x) => /^(create|update|put|deploy|set|start|stop|run|invoke|cp|sync|mv|apply|attach|detach|modify|add|enable|disable|tag|untag|publish|push|import|restore|reboot|scale)(-|$)/.test(x));
      if ((readish && !writeish) || pos.length <= 1) return null;
      return P;
    }
    case 'supabase':
      return (p0 === 'db' && p1 === 'push') || (p0 === 'functions' && p1 === 'deploy') || (p0 === 'secrets' && p1 === 'set') ? P : null;
    case 'railway':
      if (['down', 'delete'].includes(p0)) return R(`railway ${p0} removes a deployment`);
      return ['up', 'deploy'].includes(p0) ? P : null;
    case 'render':
      return /deploy/.test(p0) ? P : null;
    case 'eb':
      if (p0 === 'terminate') return R('eb terminate deletes the environment');
      return p0 === 'deploy' ? P : null;
    case 'mvn':
    case 'mvnw':
      return pos.includes('deploy') ? P : null;
    case 'gradle':
    case 'gradlew':
      return pos.some((t) => /^publish/.test(t)) ? P : null;
    case 'dotnet':
      return p0 === 'nuget' && p1 === 'push' ? P : null;
    case 'deno':
      return ['publish', 'deploy'].includes(p0) ? P : null;
    case 'glab':
    case 'hub':
    case 'tea':
      if (['view', 'list', 'ls', 'status', 'diff', 'checks'].includes(p1) || ['--version', 'help'].includes(p0) || (p0 === 'auth' && p1 === 'status')) return null;
      return P;
    default:
      return null;
  }
}

function destructiveSql(text) {
  const t = String(text || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)--(\s[^\n]*|$)/gm, ' ')
    .replace(/(^|\s)#\s[^\n]*/gm, ' ');
  if (/\bdrop\s+(table|database|schema|index|view|materialized\s+view|collection|keyspace|user|role|owned)\b/i.test(t)) return 'DROP deletes database objects and their data';
  if (/\btruncate\s+(table\s+)?["'`[]?\w/i.test(t)) return 'TRUNCATE empties a table';
  if (/\balter\s+table\b[^;]*\bdrop\b/i.test(t)) return 'ALTER TABLE ... DROP deletes a column and its data';
  if (/\b(flushall|flushdb)\b/i.test(t)) return 'FLUSHALL/FLUSHDB deletes every key';
  if (/\.dropDatabase\s*\(|\.drop\s*\(\s*\)|\.(deleteMany|remove)\s*\(\s*(\{\s*\})?\s*\)/.test(t)) return 'this deletes a whole collection';
  for (const stmt of t.split(';')) {
    if (/\bdelete\s+from\b/i.test(stmt) && !/\bwhere\b/i.test(stmt)) return 'DELETE without WHERE empties a table';
    if (/\bupdate\s+[\w."`[\]]+\s+set\b/i.test(stmt) && !/\bwhere\b/i.test(stmt)) return 'UPDATE without WHERE overwrites every row';
  }
  return null;
}

function classifyPs(name, args) {
  const PS_READ = new Set(['get-childitem', 'gci', 'dir', 'get-content', 'gc', 'type', 'select-string', 'sls', 'get-location', 'gl', 'get-item', 'gi', 'get-itemproperty', 'test-path', 'measure-object', 'measure', 'select-object', 'select', 'sort-object', 'where-object', 'where', '?', 'format-table', 'ft', 'format-list', 'fl', 'format-wide', 'out-string', 'write-output', 'write-host', 'get-command', 'gcm', 'resolve-path', 'rvpa', 'get-date', 'get-filehash', 'compare-object', 'get-process', 'gps', 'split-path', 'join-path', 'convertfrom-json', 'convertto-json', 'get-help', 'get-member', 'gm', 'get-alias', 'out-host', 'out-null', 'get-psdrive', 'get-acl', 'get-service']);
  if (PS_READ.has(name)) return { cat: 'read' };
  if (['remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir', 'rm'].includes(name)) {
    const recursive = args.some((a) => /^-r(e(c(u(r(s(e)?)?)?)?)?)?(:.*)?$/i.test(a) || /^\/s$/i.test(a));
    return recursive ? { cat: 'build', risky: 'Remove-Item -Recurse permanently removes folders' } : { cat: 'build' };
  }
  if (['format-volume', 'clear-disk', 'initialize-disk', 'remove-partition'].includes(name)) return { cat: 'build', risky: `${name} erases a disk` };
  return null;
}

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

/** Classify one simple command (already split into words). */
function classifyWords(words, opts, depth, res) {
  const pre = stripPrefixes(words);
  let innerCat = 'read';
  if (pre.inner !== null && pre.inner !== undefined) {
    const sub = analyzeShell(pre.inner, opts, depth + 1);
    mergeInto(res, sub);
    innerCat = worstCat(sub);
  }
  const w = pre.words;
  if (!w.length) {
    // Only assignments: harmless, unless they change what later commands run.
    const risky = pre.assigned.some((n) => DANGEROUS_ENV_RE.test(n));
    return { cat: risky ? 'build' : innerCat, name: '' };
  }
  if (/\$|`|…/.test(w[0])) return { cat: 'build', name: w[0], dynamic: true };
  const first = nameOf(w[0]);
  const un = unwrapRunner(first.name, w.slice(1), first.pathy, opts, depth, res);
  const info = classifyCore(un.name, un.args, opts, depth, res);
  info.name = un.name;
  if (un.pathy && info.cat === 'read') info.cat = 'build';
  if (pre.envRisk && (info.cat === 'read' || info.cat === 'test')) info.cat = 'build';
  if (CAT_RANK[innerCat] > CAT_RANK[info.cat]) info.cat = innerCat;
  if (SINKS.has(un.name)) info.sink = true;
  return info;
}

function classifyCore(name, args, opts, depth, res) {
  const ps = !!opts.ps;
  if (SHELLS.has(name)) {
    const ci = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    if (ci >= 0 && ci + 1 < args.length) {
      const sub = analyzeShell(args[ci + 1], { ...opts, ps: false }, depth + 1);
      mergeInto(res, sub);
      return { cat: worstCat(sub) };
    }
    return { cat: 'build' };
  }
  if (PS_SHELLS.has(name)) {
    const ci = args.findIndex((a) => /^-(c|command|e|ec|enc|encodedcommand)$/i.test(a));
    if (ci >= 0 && /^-(e|ec|enc|encodedcommand)$/i.test(args[ci])) return { cat: 'build', dynamic: true };
    if (ci >= 0) {
      const sub = analyzeShell(args.slice(ci + 1).join(' '), { ...opts, ps: true }, depth + 1);
      mergeInto(res, sub);
      return { cat: worstCat(sub) };
    }
    return { cat: 'build' };
  }
  if (name === 'cmd' && args.some((a) => /^\/[ck]$/i.test(a))) {
    const k = args.findIndex((a) => /^\/[ck]$/i.test(a));
    const sub = analyzeShell(args.slice(k + 1).join(' '), { ...opts, ps: true }, depth + 1);
    mergeInto(res, sub);
    return { cat: CAT_RANK[worstCat(sub)] < CAT_RANK.build ? 'build' : worstCat(sub) };
  }
  if (name === 'eval' || (ps && (name === 'invoke-expression' || name === 'iex'))) {
    if (!args.length) return { cat: 'build' };
    const sub = analyzeShell(args.join(' '), opts, depth + 1);
    mergeInto(res, sub);
    return { cat: worstCat(sub) };
  }
  if (ps && ['start-process', 'saps', 'start'].includes(name)) {
    let file = null;
    let argl = '';
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (/^-(filepath|fi|f)$/i.test(a)) {
        file = args[++i];
        continue;
      }
      if (/^-(argumentlist|args|a)$/i.test(a)) {
        argl = args[++i] || '';
        continue;
      }
      if (a.startsWith('-')) {
        if (/^-(verb|workingdirectory|wo|redirectstandard\w*|windowstyle|credential)$/i.test(a)) i++;
        continue;
      }
      if (file === null) file = a;
      else if (!argl) argl = a;
    }
    if (!file) return { cat: 'build' };
    const sub = analyzeShell(`${file} ${argl.replace(/,/g, ' ')}`, opts, depth + 1);
    mergeInto(res, sub);
    return { cat: CAT_RANK[worstCat(sub)] < CAT_RANK.build ? 'build' : worstCat(sub) };
  }
  if (name === 'osascript' && args.length) {
    return { cat: 'build', blockedWhy: "plan-first: osascript (AppleScript) can run any command, so plan-first can't check it and blocks it. Run the command directly instead." };
  }
  if (name === 'alias') {
    for (const a of args) {
      const eq = a.indexOf('=');
      if (eq > 0) mergeInto(res, analyzeShell(a.slice(eq + 1), opts, depth + 1));
    }
    return { cat: 'read' };
  }
  if (ps) {
    const p = classifyPs(name, args);
    if (p) return p;
  }
  if (name === 'git') return classifyGit(args, opts, depth, res);
  if (name === 'gh') return classifyGh(args);
  if (name === 'claude') return classifyClaudeCli(args);

  const inner = containerInner(name, args);
  if (inner) {
    if (inner.length) {
      const ii = classifyWords(inner, opts, depth + 1, res);
      absorb(res, ii);
      if (ii.db) {
        const why = destructiveSql(inner.join(' '));
        if (why) res.risky.push(why);
      }
    }
    return { cat: 'build' };
  }

  const reset = dbResetReason(name, args);
  if (reset) return { cat: 'build', risky: reset };
  if (infraReadLike(name, args)) return { cat: 'read' };
  const infra = infraLike(name, args);
  if (infra) return { cat: infra.push ? 'push' : 'build', push: !!infra.push, risky: infra.risky || null };

  // Package scripts: look inside `npm run x` / `yarn x` and judge them by what they run.
  const script = packageScriptName(name, args);
  if (script && opts.pkgScripts) {
    const scripts = opts.pkgScripts() || {};
    const bodies = [scripts[`pre${script}`], scripts[script], scripts[`post${script}`]].filter((x) => typeof x === 'string');
    if (bodies.length) {
      const si = analyzeShell(bodies.join('\n'), { ...opts, ps: false, inScript: true }, depth + 1);
      res.risky.push(...si.risky);
      if (si.push) res.push = true;
      if (si.protectedHit) res.protectedHit = true;
      res.blocked.push(...si.blocked);
      const worst = worstCat(si);
      const testy = (worst === 'read' || worst === 'test') && !si.dynamic && !si.parseError && !fileWrites(si).length;
      return { cat: testy && !hasFixFlag(args) && !args.includes('-u') ? 'test' : 'build' };
    }
  }

  if (['rm', 'unlink', 'trash', 'shred', 'rimraf'].includes(name) || (name === 'shx' && args[0] === 'rm')) {
    if (name === 'shred') return { cat: 'build', risky: 'shred destroys file contents for good' };
    const a2 = name === 'shx' ? args.slice(1) : args;
    const recursive = name === 'rimraf' || a2.some((a) => isLongPrefix(a, '--recursive') || (/^-[^-]/.test(a) && /[rR]/.test(a)));
    if (recursive) {
      const targets = a2.filter((a) => !a.startsWith('-'));
      // Deleting build output (dist, coverage...) is routine and can be regenerated.
      if (targets.length && targets.every((t) => ARTIFACT_RE.test(t))) return { cat: opts.inScript ? 'test' : 'build' };
      return { cat: 'build', risky: 'rm -r permanently deletes folders and everything in them' };
    }
    return { cat: 'build' };
  }
  if (name === 'find') {
    if (args.includes('-delete')) return { cat: 'build', risky: 'find -delete permanently deletes every file it matches' };
    const ei = args.findIndex((a) => ['-exec', '-execdir', '-ok', '-okdir'].includes(a));
    if (ei >= 0) {
      let end = args.findIndex((a, k) => k > ei && (a === ';' || a === '+'));
      if (end < 0) end = args.length;
      const innerInfo = classifyWords(args.slice(ei + 1, end), opts, depth + 1, res);
      absorb(res, innerInfo);
      if (innerInfo.risky) return { cat: 'build' };
      if (['rm', 'unlink', 'shred', 'remove-item', 'rimraf'].includes(innerInfo.name)) return { cat: 'build', risky: 'find -exec rm deletes every file it matches' };
      return { cat: innerInfo.cat === 'read' && readGuard('find', args.slice(0, ei).concat(args.slice(end + 1)), opts) ? 'read' : 'build' };
    }
    return { cat: readGuard('find', args, opts) ? 'read' : 'build' };
  }
  if (name === 'dd' && args.some((a) => a.startsWith('of='))) return { cat: 'build', risky: 'dd overwrites raw disk or file data' };
  if (/^mkfs/.test(name) || ['wipefs', 'fdisk', 'sfdisk', 'parted'].includes(name)) return { cat: 'build', risky: `${name} erases a disk` };
  if (name === 'diskutil' && args.some((a) => /^(erase|partition|zero|secureErase|reformat)/i.test(a))) return { cat: 'build', risky: 'diskutil erase wipes a disk' };
  if (DOWNLOADERS.has(name)) {
    const toCodeHost = /(github\.com|gitlab\.com|bitbucket\.org)/i.test(args.join(' '));
    const unknownHost = args.some((a) => /\$|`|…/.test(a));
    const write = hasWriteMethod(name, args);
    if (write && (toCodeHost || unknownHost)) return { cat: 'push', push: true, downloader: true };
    if (!write && curlLocalRead(name, args)) return { cat: 'read' };
    return { cat: 'build', downloader: true };
  }
  if (DB_CLIENTS.has(name) || (name === 'wrangler' && args.includes('execute')) || (name === 'prisma' && args.includes('execute'))) {
    return { cat: 'build', db: true };
  }
  if (auditOrInfoLike(name, args)) return { cat: 'read' };
  if (testLike(name, args)) return { cat: 'test' };
  // `yarn <bin>` / `pnpm <bin>` run a project tool: check the tool itself.
  if (['yarn', 'pnpm'].includes(name) && args[0] && !args[0].startsWith('-') && !PM_BUILTINS.has(args[0])) {
    const innerInfo = classifyWords(args, opts, depth + 1, res);
    return { ...innerInfo, cat: innerInfo.cat === 'read' ? 'build' : innerInfo.cat };
  }
  if (READ_CMDS.has(name)) return { cat: readGuard(name, args, opts) ? 'read' : 'build' };
  return { cat: 'build' };
}

function packageScriptName(name, args) {
  const pos = args.filter((a) => !a.startsWith('-'));
  const p0 = pos[0] || '';
  if (name === 'npm') {
    if (['test', 't', 'tst'].includes(p0)) return 'test';
    if (p0 === 'start') return 'start';
    if (['run', 'run-script', 'rum', 'urn'].includes(p0)) return pos[1] || null;
    return null;
  }
  if (['yarn', 'pnpm', 'bun'].includes(name)) {
    if (p0 === 'run') return pos[1] || null;
    if (p0 === 'test' || p0 === 't') return 'test';
    if (p0 === 'start') return 'start';
    if (p0 && !PM_BUILTINS.has(p0) && name !== 'bun') return p0;
  }
  return null;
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

/**
 * Analyse a whole shell command. Returns its segments with a category each
 * (read, test, git-local, build, push), plus everything risky, outward or
 * protected that was found anywhere in it, including inside $( ), bash -c,
 * eval, package scripts and git aliases.
 */
function sqlFilesFromWords(words) {
  const files = [];
  words.forEach((wd, k) => {
    if (['-f', '--file', '-i', '--init', '--input'].includes(wd) && words[k + 1]) files.push(words[k + 1]);
    const m = /^--(file|init|input)=(.+)$/.exec(wd);
    if (m) files.push(m[2]);
    const r = /(^|\s)\.read\s+(\S+)/.exec(wd);
    if (r) files.push(r[2]);
    if (wd === '.read' && words[k + 1]) files.push(words[k + 1]);
  });
  return files;
}

function scanSqlFiles(files, opts, res) {
  for (const f of files) {
    try {
      const abs = path.resolve(opts.cwd || process.cwd(), f);
      const st = fs.statSync(abs);
      if (st.isFile() && st.size < 4 * 1024 * 1024) {
        const why = destructiveSql(fs.readFileSync(abs, 'utf8'));
        if (why) res.risky.push(`${why} (in ${f})`);
      }
    } catch (_) {
      /* unreadable file: nothing to scan */
    }
  }
}

/**
 * Analyse a whole shell command. Returns its segments with a category each
 * (read, test, git-local, build, push), plus everything risky, outward or
 * protected that was found anywhere in it, including inside $( ), bash -c,
 * eval, package scripts, containers and git aliases.
 */
function analyzeShell(cmd, opts, depth) {
  opts = opts || {};
  depth = depth || 0;
  const res = { segments: [], nested: [], risky: [], push: false, subst: false, parseError: null, writeTargets: [], protectedHit: false, ops: new Set(), dynamic: false, dynamicWrite: false, blocked: [] };
  if (depth > 6) {
    res.parseError = 'the command is nested too deeply to check';
    return res;
  }
  const t = tokenize(cmd, !!opts.ps);
  if (t.error) res.parseError = t.error;
  t.ops.forEach((o) => res.ops.add(o));
  if (t.substs.length) res.subst = true;

  const infos = t.segments.map((seg) => {
    const info = classifyWords(seg.words, opts, depth, res);
    info.seg = seg;
    absorb(res, info);
    for (const r of seg.redirects) {
      if (OUTPUT_REDIRS.has(r.op) || r.op === '<>') {
        if (String(r.target).startsWith('&')) continue;
        if (/\$|`|…|[*?]/.test(String(r.target))) res.dynamicWrite = true;
        res.writeTargets.push(r.target);
      }
    }
    return info;
  });
  res.segments = infos;

  // Pipelines: a download piped into a shell, SQL piped into a database client.
  const groups = [];
  let group = [];
  t.segments.forEach((seg, k) => {
    group.push(infos[k]);
    if (seg.after !== '|' && seg.after !== '|&') {
      groups.push(group);
      group = [];
    }
  });
  if (group.length) groups.push(group);
  for (const g of groups) {
    const dl = g.findIndex((x) => x.downloader);
    if (dl >= 0 && g.slice(dl + 1).some((x) => x.sink)) res.risky.push('piping a download straight into a shell runs code from the internet');
    if (g.some((x) => x.db)) {
      const text = g.map((x) => x.seg.words.join(' ') + '\n' + x.seg.heredocs.join('\n') + '\n' + x.seg.redirects.filter((r) => r.op === '<<<').map((r) => r.target).join('\n')).join('\n');
      const why = destructiveSql(text);
      if (why) res.risky.push(why);
      const files = [];
      for (const x of g) {
        if (['cat', 'type', 'get-content', 'gc', 'head', 'tail', 'less'].includes(x.name)) files.push(...x.seg.words.slice(1).filter((a) => !a.startsWith('-')));
        files.push(...x.seg.redirects.filter((r) => r.op === '<').map((r) => r.target));
        if (x.db) files.push(...sqlFilesFromWords(x.seg.words));
      }
      scanSqlFiles(files, opts, res);
    }
  }
  // A download saved to a file and then run in the same command.
  const downloaded = new Set();
  const normF = (f) => String(f).replace(/^\.\//, '');
  for (const x of infos) {
    if (!x.downloader) continue;
    const w = x.seg.words;
    w.forEach((a, k) => {
      if (['-o', '--output', '-O', '--output-document'].includes(a) && w[k + 1]) downloaded.add(normF(w[k + 1]));
      const m = /^--(output|output-document)=(.+)$/.exec(a);
      if (m) downloaded.add(normF(m[2]));
    });
    x.seg.redirects.forEach((r) => OUTPUT_REDIRS.has(r.op) && downloaded.add(normF(r.target)));
  }
  if (downloaded.size) {
    for (const x of infos) {
      if (x.downloader) continue;
      if (x.seg.words.some((wd, k) => downloaded.has(normF(wd)) && (k === 0 || x.sink))) {
        res.risky.push('running a script straight after downloading it runs code from the internet');
      }
    }
  }
  // Substitutions: check what runs inside them too.
  for (const inner of t.substs) {
    const sub = analyzeShell(inner, opts, depth + 1);
    mergeInto(res, sub);
    if (sub.segments.some((x) => x.downloader) && infos.some((x) => x.sink)) {
      res.risky.push('running a downloaded script runs code from the internet');
    }
  }
  res.risky = uniq(res.risky);
  return res;
}

// ---------------------------------------------------------------------------
// MCP tools
// ---------------------------------------------------------------------------

const READ_VERBS = new Set(['get', 'list', 'read', 'search', 'fetch', 'find', 'describe', 'view', 'show', 'lookup', 'retrieve', 'query', 'count', 'check', 'inspect', 'explain', 'status', 'info', 'download', 'export', 'browse', 'preview', 'resolve', 'validate', 'analyze', 'summarize', 'select', 'ls', 'cat', 'diff', 'compare', 'estimate', 'whoami', 'me', 'scan', 'ping', 'health', 'metadata', 'stats', 'logs', 'log', 'history', 'guide']);
const WRITE_WORDS = new Set(['create', 'update', 'delete', 'remove', 'write', 'edit', 'put', 'post', 'patch', 'set', 'add', 'insert', 'upsert', 'merge', 'push', 'commit', 'deploy', 'publish', 'send', 'run', 'execute', 'exec', 'apply', 'drop', 'reset', 'truncate', 'move', 'rename', 'upload', 'close', 'reopen', 'approve', 'dismiss', 'rerun', 'cancel', 'trigger', 'dispatch', 'fork', 'transfer', 'archive', 'lock', 'unlock', 'assign', 'label', 'comment', 'reply', 'review', 'restore', 'rollback', 'promote', 'redeploy', 'destroy', 'wipe', 'purge', 'migrate', 'mkdir', 'copy', 'replace', 'or']);
const DB_SERVER_RE = /postgres|supabase|sql|mysql|maria|mongo|redis|prisma|neon|planetscale|firebase|firestore|dynamo|database|(^|[_-])db($|[_-])|turso|\bd1\b|bigquery|snowflake|clickhouse|cockroach|cassandra|elastic|pinecone|qdrant|weaviate|airtable/i;
const DEPLOY_SERVER_RE = /vercel|netlify|heroku|(^|[_-])fly($|[_-])|render|railway|aws|gcp|gcloud|azure|cloudflare|kubernetes|k8s|docker|terraform|deploy|pulumi|digitalocean|fastly|aptible|coolify/i;
const CODEHOST_SERVER_RE = /github|gitlab|bitbucket|gitea|codeberg|azure[_-]?devops/i;
const FILES_SERVER_RE = /filesystem|(^|[_-])fs($|[_-])|files?($|[_-])|desktop[_-]?commander|shell|terminal|editor|(^|[_-])ide($|[_-])|(^|[_-])git($|[_-])|code[_-]?runner|exec/i;
const CODEHOST_TOOL_RE = /pull_?request|(^|_)prs?($|_)|issue|release|workflow|gist|repositor|push_files|create_branch|delete_branch|commit|merge|fork|create_or_update_file/i;
const CLOUD_APP_RE = /claude_ai|google|drive|gmail|calendar|notion|slack|docs|sheets|slides|figma|linear|jira|confluence|asana|easel/i;
const FILES_TOOL_RE = /(write|edit|create|move|rename|delete|remove|patch|mkdir|append|replace)[_-]?(file|files|directory|dir|folder)|apply[_-]?(patch|diff|edit)|str[_-]?replace|run[_-]?(command|shell|script|code)|execute[_-]?(command|shell|script|code)|(^|[_-])(exec|shell|bash)($|[_-])/i;

function collectStrings(obj, out, depth) {
  out = out || [];
  depth = depth || 0;
  if (depth > 6 || out.length > 300) return out;
  if (typeof obj === 'string') out.push(obj);
  else if (Array.isArray(obj)) obj.forEach((x) => collectStrings(x, out, depth + 1));
  else if (obj && typeof obj === 'object') Object.values(obj).forEach((x) => collectStrings(x, out, depth + 1));
  return out;
}

function sqlIsReadOnly(text) {
  const stmts = String(text).split(';').map((s) => s.trim()).filter(Boolean);
  if (!stmts.length) return true;
  return stmts.every((s) => /^(select|with|explain|show|describe|desc|values|table)\b/i.test(s) && !/\b(insert|update|delete|merge|alter|create|drop|truncate|grant|revoke)\b/i.test(s)) ||
    stmts.every((s) => /^pragma\b/i.test(s) && !s.includes('='));
}

function classifyMcp(toolName, input) {
  const m = /^mcp__(.+?)__(.+)$/.exec(toolName);
  const server = m ? m[1] : toolName;
  const tool = m ? m[2] : '';
  const words = tool
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_\-.\s]+/)
    .filter(Boolean);
  const strings = collectStrings(input);
  const sqlText = strings.filter((s) => /\b(select|insert|update|delete|drop|create|alter|truncate|with|merge|grant)\b/i.test(s)).join(';\n');
  const sqlTool = words.some((w) => ['sql', 'query', 'execute', 'exec', 'run', 'statement'].includes(w));
  const cloud = CLOUD_APP_RE.test(server);
  let kind;
  if (CODEHOST_SERVER_RE.test(server) || (!cloud && CODEHOST_TOOL_RE.test(tool))) kind = 'codehost';
  else if (DB_SERVER_RE.test(server) || (!cloud && words.some((w) => ['sql', 'database', 'table', 'collection', 'migration', 'schema'].includes(w)))) kind = 'db';
  else if (DEPLOY_SERVER_RE.test(server) || (!cloud && words.some((w) => ['deploy', 'deployment', 'redeploy'].includes(w)))) kind = 'deploy';
  else if (cloud) kind = 'other';
  else kind = 'files'; // unknown servers (IDE, code tools...) may change code: treat them like file tools

  let read = READ_VERBS.has(words[0]) && !words.some((w) => WRITE_WORDS.has(w));
  if (kind === 'db' && sqlTool && sqlText) read = sqlIsReadOnly(sqlText);
  if (kind === 'db' && read && sqlText && !sqlIsReadOnly(sqlText)) read = false;
  if (kind === 'files' && FILES_TOOL_RE.test(tool)) read = false;
  if (kind === 'codehost' && CODEHOST_TOOL_RE.test(tool) && !READ_VERBS.has(words[0])) read = false;

  let risky = null;
  if (!read) {
    const sqlWhy = kind === 'db' ? destructiveSql(sqlText) : null;
    if (sqlWhy) risky = sqlWhy;
    else if (words.some((w) => ['drop', 'truncate', 'wipe', 'purge', 'destroy'].includes(w))) risky = `${tool} deletes data permanently`;
    else if (words.includes('reset') && (kind === 'db' || kind === 'deploy')) risky = `${tool} resets data`;
    else if (words.some((w) => ['delete', 'remove'].includes(w)) && words.some((w) => ['database', 'db', 'project', 'branch', 'table', 'collection', 'bucket', 'instance', 'schema', 'repository', 'repo', 'app', 'service', 'site', 'deployment', 'volume', 'cluster'].includes(w))) {
      risky = `${tool} deletes something that can't be brought back`;
    }
  }
  return { server, tool, kind, read, risky };
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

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

function deny(reason) {
  return { deny: reason };
}

/** Grant the action only if every one-time permission it needs is present. */
function requireGrants(ctx, state, need) {
  const risky = need.risky || [];
  const missing = [];
  if (risky.length && !riskyOk(ctx, state)) missing.push(riskyMsg(risky));
  if (need.push && !pushOk(ctx, state)) missing.push(pushMsg(ctx, state));
  if (missing.length) return deny(missing.join('\n\n'));
  return { consume: { risky: risky.length > 0, push: !!need.push } };
}

// ---------------------------------------------------------------------------
// PreToolUse
// ---------------------------------------------------------------------------

function isPlanFirstAgent(agentType) {
  return /(repo-explorer|senior-swe|security-reviewer)$/.test(String(agentType || ''));
}

function relInProject(ctx, abs) {
  return isInside(abs, ctx.projectDir) ? toPosix(path.relative(ctx.projectDir, abs)) : null;
}

function isTmpTarget(ctx, target) {
  const abs = realish(path.resolve(ctx.projectDir, String(target)));
  return ctx.tmpDirs.some((d) => isInside(abs, d)) && !isInside(abs, ctx.dataDir) && !isInside(abs, ctx.projectDir);
}

function isPlanDirTarget(ctx, target) {
  const abs = realish(path.resolve(ctx.projectDir, String(target)));
  const rel = relInProject(ctx, abs);
  return rel === 'docs' || rel === 'docs/plans';
}

function isPlanDocTarget(ctx, target) {
  const abs = realish(path.resolve(ctx.projectDir, String(target)));
  const rel = relInProject(ctx, abs);
  return !!rel && PLAN_DOC_RE.test(rel);
}

function checkFileTool(ctx, state, mode, active, ti) {
  const raw = ti.file_path || ti.notebook_path || ti.path || '';
  if (!raw) return deny("plan-first: this edit has no file path, so it can't be checked.");
  const abs = realish(path.isAbsolute(raw) ? raw : path.join(ctx.projectDir, raw));
  const rel = relInProject(ctx, abs);
  const content = [ti.content, ti.new_string, ti.new_source, ...(Array.isArray(ti.edits) ? ti.edits.map((e) => e && e.new_string) : [])]
    .filter((x) => typeof x === 'string')
    .join('\n');

  if (isProtectedPath(ctx, abs)) return deny(PROTECTED_MSG);
  if (mode.agent) return deny(AGENT_MSG);
  const secret = findSecret(content);
  if (secret && !(isEnvFile(abs) && gitIgnored(ctx, abs))) return deny(secretMsg(secret, rel || abs));

  if (rel && PLAN_DOC_RE.test(rel)) {
    if (active && rel === active.plan) {
      return {
        context:
          'plan-first: you are editing the approved plan. Any change to it cancels the approval and locks code again; ' +
          'the user will have to type `approve plan` after a new senior review. Track progress in the ' +
          `${sidecar(active.plan, 'notes')} file instead.`,
      };
    }
    return {};
  }
  if (!rel) {
    if (ctx.tmpDirs.some((d) => isInside(abs, d))) {
      return mode.building ? {} : deny(lockedMsg(ctx, state, `Writing ${abs} needs an approved plan (while locked, only docs/plans/ can be written).`));
    }
    return deny(`plan-first: ${abs} is outside this project. plan-first only lets Claude change files inside the project (and temporary folders).`);
  }
  if (mode.building) return {};
  if (mode.quick) {
    if (!fs.existsSync(abs)) return deny('plan-first: `quick fix` only covers files that already exist. Creating a new file needs a plan.');
    const why = quickFixBlockedReason(rel);
    if (why) return deny(`plan-first: \`quick fix\` can't touch ${why} (${rel}). That needs a plan the user approves.`);
    const files = new Set(state.quickFix.files || []);
    if (!files.has(rel) && files.size >= QUICK_FIX_MAX_FILES) {
      return deny(`plan-first: \`quick fix\` allows up to ${QUICK_FIX_MAX_FILES} files and has already used ${[...files].join(', ')}. A bigger change needs a plan.`);
    }
    files.add(rel);
    state.quickFix.files = [...files];
    state._dirty = true;
    return {};
  }
  return deny(lockedMsg(ctx, state, `Changing ${rel} needs an approved plan.`));
}

function checkEnvCommit(ctx, segs) {
  for (const s of segs) {
    const args = s.gitArgs || [];
    const specs = args.filter((a) => !a.startsWith('-'));
    if (s.gitSub === 'add') {
      const force = args.some((a) => isLongPrefix(a, '--force') || (/^-[^-]/.test(a) && a.includes('f')));
      const broad =
        args.some((a) => ['--all', '--update', '--no-ignore-removal'].includes(a) || isLongPrefix(a, '--all') || a.startsWith('--pathspec-from-file') || (/^-[^-]/.test(a) && /[Au]/.test(a))) ||
        specs.some((sp) => sp.startsWith(':') || /[*?[]/.test(sp));
      let cands = gitLines(ctx, ['ls-files', '--others', '--exclude-standard']).concat(gitLines(ctx, ['ls-files', '--modified'])).filter(isEnvFile);
      if (force) cands = cands.concat(specs.map(normSpec).filter(isEnvFile));
      for (const f of uniq(cands)) {
        if (broad || specs.some((sp) => pathspecCovers(sp, f))) return envMsg(f);
      }
    }
    if (s.gitSub === 'update-index' && specs.map(normSpec).some(isEnvFile)) return envMsg(specs.map(normSpec).find(isEnvFile));
    if (s.gitSub === 'commit') {
      let files = gitLines(ctx, ['diff', '--cached', '--name-only']);
      if (args.some((a) => a === '--all' || (/^-[^-]/.test(a) && a.includes('a')))) files = files.concat(gitLines(ctx, ['diff', '--name-only']));
      const bad = files.find(isEnvFile);
      if (bad) return envMsg(bad);
    }
  }
  return null;
}

function normSpec(spec) {
  return path.posix.normalize(String(spec).replace(/\\/g, '/')).replace(/^\.\//, '').replace(/\/$/, '');
}

function pathspecCovers(spec, file) {
  const s = normSpec(spec);
  if (['.', ':/', '*', ':(top)', ''].includes(s)) return true;
  if (s === file || file.startsWith(s + '/')) return true;
  if (/[*?[]/.test(s)) {
    const re = new RegExp('^' + s.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    return re.test(file) || re.test(path.posix.basename(file));
  }
  return false;
}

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

function checkShell(ctx, state, mode, tool, ti) {
  if (tool === 'Monitor' && typeof ti.command !== 'string') return {};
  const cmd = String(ti.command == null ? '' : ti.command);
  const a = analyzeShell(cmd, shellOpts(ctx, tool === 'PowerShell'));
  const all = a.segments.concat(a.nested || []);
  const writes = fileWrites(a);

  const secret = findSecret(cmd);
  if (secret) return deny(secretMsg(secret, 'a command'));
  if (a.parseError) return deny(`plan-first: couldn't check this command safely (${a.parseError}). Write it more simply.`);
  if (a.blocked.length) return deny(a.blocked[0]);
  if (mentionsDataDir(ctx, cmd) || a.protectedHit) return deny(PROTECTED_MSG);
  if (mentionsSettings(ctx, cmd)) {
    const view = all.every((s) => s.cat === 'read' && PURE_VIEW.has(s.name)) && !writes.length;
    if (!view) return deny(PROTECTED_MSG);
  }
  if (a.dynamic) {
    const dyn =
      "plan-first: this command builds its own command name from a variable or $( ), so plan-first can't tell what " +
      'it runs. Write the command out in full.';
    return deny(a.risky.length ? `${riskyMsg(a.risky)}\n\n${dyn}` : dyn);
  }
  if (a.dynamicWrite) {
    return deny("plan-first: this command writes to a path built from a variable or a wildcard, so plan-first can't tell where it writes. Write the path out in full.");
  }
  if (mode.agent) {
    const ok = all.every((s) => (s.cat === 'read' || s.cat === 'test') && !s.risky) && !writes.length && !a.risky.length && !a.push;
    return ok ? {} : deny(AGENT_MSG);
  }
  const envProblem = checkEnvCommit(ctx, all);
  if (envProblem) return deny(envProblem);

  if (!mode.building) {
    const blocked = [];
    for (const s of all) {
      if (s.risky) continue; // handled by `allow risky step` below
      if (s.cat === 'read' || s.cat === 'test' || s.cat === 'push') continue;
      if (s.cat === 'git-local' && mode.quick) continue;
      blocked.push(`\`${s.name || 'a variable change'}\``);
    }
    const badWrites = writes.filter((t) => !isPlanDocTarget(ctx, t) && !isTmpTarget(ctx, t));
    if (badWrites.length) blocked.push(`writing to ${badWrites.join(', ')}`);
    if (blocked.length) {
      const parts = [lockedMsg(ctx, state, `This command does more than read or run tests: ${uniq(blocked).join(', ')}.`)];
      if (a.risky.length && !riskyOk(ctx, state)) parts.push(riskyMsg(a.risky));
      if (a.push && !pushOk(ctx, state)) parts.push(pushMsg(ctx, state));
      return deny(parts.join('\n\n'));
    }
  }
  return requireGrants(ctx, state, { push: a.push, risky: a.risky });
}

function checkReadTool(ctx, tool, ti) {
  for (const v of [ti.file_path, ti.path, ti.pattern, ti.notebook_path]) {
    if (typeof v !== 'string' || !v) continue;
    const str = v.replace(/^~(?=[\\/]|$)/, ctx.home);
    if (/plugins[\\/]+data\b/i.test(str) || str.includes(ctx.dataDir) || /state-key/.test(str)) return deny(PROTECTED_READ_MSG);
    if (path.isAbsolute(str)) {
      const base = realish(str.replace(/[*?[{].*$/, '') || path.sep);
      if (isInside(base, ctx.dataDir)) return deny(PROTECTED_READ_MSG);
      // Searching a folder that contains the lock files (e.g. the home folder) could read them too.
      if (tool === 'Grep' && isInside(ctx.dataDir, base)) return deny(PROTECTED_READ_MSG);
    }
  }
  return {};
}

function checkMcp(ctx, state, mode, tool, ti) {
  const m = classifyMcp(tool, ti);
  if (mode.agent && !m.read) return deny(AGENT_MSG);
  if (!m.read) {
    const secret = findSecret(collectStrings(ti).join('\n'));
    if (secret) return deny(secretMsg(secret, `a ${tool} call`));
  }
  if (m.read) return {};
  if (m.kind === 'codehost') return requireGrants(ctx, state, { push: true, risky: m.risky ? [m.risky] : [] });
  if (m.kind === 'deploy') return requireGrants(ctx, state, { push: true, risky: m.risky ? [m.risky] : [] });
  if (m.kind === 'db' || m.kind === 'files') {
    if (!mode.building) {
      const what = m.kind === 'db' ? 'changes a database' : 'changes files or runs commands';
      return deny(lockedMsg(ctx, state, `The MCP tool ${tool} ${what}.`));
    }
    return requireGrants(ctx, state, { risky: m.risky ? [m.risky] : [] });
  }
  // Other MCP tools (email, calendars, docs...) don't touch code; they keep
  // Claude Code's normal permission prompts. Destructive ones still need OK.
  return requireGrants(ctx, state, { risky: m.risky ? [m.risky] : [] });
}

function onPreTool(ctx) {
  const tool = String(ctx.input.tool_name || '');
  const ti = ctx.input.tool_input && typeof ctx.input.tool_input === 'object' ? ctx.input.tool_input : {};
  const state = loadState(ctx);
  const active = currentApproval(ctx, state);
  const mode = { building: !!active, quick: quickFixOk(ctx, state), agent: isPlanFirstAgent(ctx.agentType) };

  let r = {};
  if (FILE_TOOLS.has(tool)) r = checkFileTool(ctx, state, mode, active, ti);
  else if (SHELL_TOOLS.has(tool)) r = checkShell(ctx, state, mode, tool, ti);
  else if (tool === 'CodeHost') r = mode.agent ? deny(AGENT_MSG) : requireGrants(ctx, state, { push: true });
  else if (AGENT_TOOLS.has(tool) || tool === 'Workflow') r = mode.agent ? deny(AGENT_MSG) : {};
  else if (READ_TOOLS.has(tool)) r = checkReadTool(ctx, tool, ti);
  else if (tool.startsWith('mcp__')) r = checkMcp(ctx, state, mode, tool, ti);

  if (r.consume) {
    if (r.consume.risky) state.risky = null;
    if (r.consume.push) state.push = null;
    if (r.consume.risky || r.consume.push) state._dirty = true;
  }
  if (state._dirty) saveState(ctx, state);
  if (r.deny) {
    return {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r.deny },
    };
  }
  if (r.context) return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: r.context } };
  return null;
}

// ---------------------------------------------------------------------------
// PostToolUse / PostToolUseFailure / SubagentStop: record what happened
// ---------------------------------------------------------------------------

function recordVerdict(ctx, state, agentType, text) {
  const t = String(agentType || '');
  const kind = /senior-swe$/.test(t) ? 'senior' : /security-reviewer$/.test(t) ? 'security' : null;
  if (!kind) return;
  const v = lastVerdict(text);
  if (!v) return;
  if (kind === 'senior' && !['READY', 'NOT READY'].includes(v)) return;
  if (kind === 'security' && !['PASS', 'FAIL'].includes(v)) return;
  state.verdicts[kind] = { verdict: v, at: ctx.now, seq: nextSeq(state) };
}

function onPostTool(ctx, failed) {
  const tool = String(ctx.input.tool_name || '');
  const ti = ctx.input.tool_input && typeof ctx.input.tool_input === 'object' ? ctx.input.tool_input : {};
  const state = loadState(ctx);
  const active = currentApproval(ctx, state);

  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = String(ti.command || '');
    const a = analyzeShell(cmd, shellOpts(ctx, tool === 'PowerShell'));
    const all = a.segments.concat(a.nested || []);
    const writes = fileWrites(a).filter((t) => !isPlanDocTarget(ctx, t) && !isTmpTarget(ctx, t));
    const codeFree = !a.parseError && all.every((s) => ['read', 'test', 'git-local', 'push'].includes(s.cat) && !s.risky) && !writes.length;
    const isTheTest = active && normCmd(cmd) === active.testCommand && !ti.run_in_background;
    if (!codeFree) markCodeChange(ctx, state);
    if (isTheTest) {
      if (failed) state.testPass = null;
      else state.testPass = { command: active.testCommand, at: ctx.now, seq: nextSeq(state) };
      state._dirty = true;
    }
  } else if (FILE_TOOLS.has(tool) && !failed) {
    const raw = ti.file_path || ti.notebook_path || ti.path || '';
    if (raw) {
      const abs = realish(path.isAbsolute(raw) ? raw : path.join(ctx.projectDir, raw));
      const rel = relInProject(ctx, abs);
      if (!(rel && PLAN_DOC_RE.test(rel))) markCodeChange(ctx, state);
    }
  } else if (AGENT_TOOLS.has(tool) && !failed) {
    recordVerdict(ctx, state, ti.subagent_type, collectStrings(ctx.input.tool_response).join('\n'));
  }
  if (state._dirty) saveState(ctx, state);
  return null;
}

function onSubagentStop(ctx) {
  const state = loadState(ctx);
  recordVerdict(ctx, state, ctx.input.agent_type, ctx.input.last_assistant_message);
  if (state._dirty) saveState(ctx, state);
  return null;
}

// ---------------------------------------------------------------------------
// Stop: close the plan when it is really finished, otherwise remind once
// ---------------------------------------------------------------------------

function finishStatus(ctx, state, active) {
  const missing = [];
  const change = state.lastChange && state.lastChange.seq > (active.approvedSeq || 0) ? state.lastChange : { seq: active.approvedSeq || 0, at: active.approvedAt };
  const reviewRel = sidecar(active.plan, 'review');
  const review = readProjectFile(ctx, reviewRel);
  if (!review) missing.push(`the security review file (${reviewRel}) hasn't been written`);
  else {
    if (lastVerdict(review.text) !== 'PASS') missing.push(`${reviewRel} doesn't end with \`VERDICT: PASS\``);
    if (!(review.mtimeMs > change.at)) missing.push(`${reviewRel} is older than the last code change`);
  }
  const sec = state.verdicts.security;
  if (!sec || sec.verdict !== 'PASS' || !(sec.seq > change.seq)) missing.push("the security-reviewer agent hasn't returned `VERDICT: PASS` since the last code change");
  const tp = state.testPass;
  if (!tp || tp.command !== active.testCommand || !(tp.seq > change.seq)) {
    missing.push(`the full test command (\`${active.testCommand}\`) hasn't passed since the last code change (run it exactly, in the foreground)`);
  }
  return missing;
}

function onStop(ctx) {
  if (ctx.input.stop_hook_active) return null;
  const state = loadState(ctx);
  const active = currentApproval(ctx, state);
  if (!active) {
    if (state._dirty) saveState(ctx, state);
    return null;
  }
  const missing = finishStatus(ctx, state, active);
  if (!missing.length) {
    state.finished.push({ plan: active.plan, hash: active.hash, finishedAt: ctx.now, part: active.part || null });
    state.approved = null;
    state.testPass = null;
    const next = active.part && active.part[0] < active.part[1] ? ` If this was part ${active.part[0]} of ${active.part[1]}, plan part ${active.part[0] + 1} next, on a new branch on top of this one.` : '';
    state.notice = `Plan ${active.plan} is finished and code is locked again.${next}`;
    saveState(ctx, state);
    return {
      systemMessage: `plan-first: ${active.plan} is finished. The security review passed and the full test command passed after the last code change. Code is locked again.`,
    };
  }
  const key = `${ctx.sessionId}:${ctx.input.prompt_id || 'turn'}`;
  if (state.remindedKey === key) {
    if (state._dirty) saveState(ctx, state);
    return null;
  }
  state.remindedKey = key;
  saveState(ctx, state);
  return {
    decision: 'block',
    reason:
      `plan-first: the approved plan ${active.plan}${partLabel(active)} isn't finished yet: ${missing.join('; ')}. ` +
      'Finish these steps. If you are waiting for the user, or something is stuck, tell them in plain English what is ' +
      'left and stop. (plan-first reminds you once per turn.)',
  };
}

// ---------------------------------------------------------------------------
// UserPromptSubmit: the phrases
// ---------------------------------------------------------------------------

function phraseApprovePlan(ctx, state) {
  const active = currentApproval(ctx, state);
  const list = listPlans(ctx);
  const refuse = (why) => ({ user: `Not approved: ${why}`, claude: `The plan was NOT approved: ${why} Explain this to the user in plain English and fix what's missing. Ask them to type \`approve plan\` again only when it's fixed.` });
  if (!list.length) return refuse('there is no plan in docs/plans/ yet (plans are named docs/plans/<date>-<name>.md).');
  const plan = readProjectFile(ctx, list[0].rel);
  if (!plan) return refuse(`${list[0].rel} could not be read.`);
  if (active) {
    if (active.plan === plan.rel) return { user: `${plan.rel} is already approved.`, claude: `${plan.rel} was already approved; nothing changed.` };
    return refuse(
      `another plan is still being built: ${active.plan}. plan-first works on one feature at a time. Finish that plan ` +
        'first (or the user can type `cancel plan` to stop it), then this one can be approved.'
    );
  }
  if (state.finished.some((f) => f.plan === plan.rel && f.hash === plan.hash)) {
    return refuse(`${plan.rel} is already finished. New work needs a new plan.`);
  }
  const info = parsePlan(plan.text);
  const problems = [];
  if (info.missing.length) problems.push(`these sections are missing: ${info.missing.join(', ')}`);
  if (info.needsAnswer) problems.push('it still has [NEEDS ANSWER] markers');
  const tp = testCommandProblem(info.testCommand);
  if (tp) problems.push(tp);
  const seniorRel = sidecar(plan.rel, 'senior');
  const senior = readProjectFile(ctx, seniorRel);
  if (!senior) problems.push(`the senior review (${seniorRel}) is missing`);
  else {
    if (!(senior.mtimeMs > plan.mtimeMs)) problems.push('the senior review is older than the plan, so the plan changed after it was reviewed');
    const v = lastVerdict(senior.text);
    if (v !== 'READY') problems.push(`the senior review doesn't end with \`VERDICT: READY\`${v ? ` (it says ${v})` : ''}`);
  }
  const sv = state.verdicts.senior;
  if (!sv || sv.verdict !== 'READY' || !(sv.at > plan.mtimeMs)) {
    problems.push('plan-first has no record of the senior-swe agent itself returning `VERDICT: READY` for the latest version of the plan');
  }
  if (info.buildsOn) {
    const prev = normalizePlanRef(info.buildsOn);
    if (!state.finished.some((f) => f.plan === prev)) {
      problems.push(`this part builds on ${prev}, which isn't finished yet. Parts are built one at a time, in order`);
    }
  }
  if (problems.length) return refuse(`${plan.rel} can't be approved yet: ${problems.join('; ')}.`);

  state.approved = {
    plan: plan.rel,
    hash: plan.hash,
    approvedAt: ctx.now,
    approvedSeq: nextSeq(state),
    sessionId: ctx.sessionId,
    testCommand: normCmd(info.testCommand),
    part: info.part,
    buildsOn: info.buildsOn ? normalizePlanRef(info.buildsOn) : null,
  };
  state.testPass = null;
  state._dirty = true;
  return {
    user: `Plan approved. Building is unlocked for ${plan.rel}${partLabel(state.approved)}.`,
    claude:
      `${plan.rel}${partLabel(state.approved)} is approved and building is unlocked. Follow step 4 of the plan-feature ` +
      'skill: first run the existing tests and record what already fails in ' +
      `${sidecar(plan.rel, 'notes')}, then build only what the plan says, with tests. Do not edit the plan itself: ` +
      'that cancels the approval. Pushing still needs `approve push`, and destructive commands still need ' +
      '`allow risky step`. The plan closes when ' +
      `${sidecar(plan.rel, 'review')} says \`VERDICT: PASS\` and \`${state.approved.testCommand}\` has passed, both after the last code change.`,
  };
}

function phraseQuickFix(ctx, state) {
  state.quickFix = { sessionId: ctx.sessionId, files: [], at: ctx.now };
  state._dirty = true;
  const msg = `Quick fix allowed: Claude may edit up to ${QUICK_FIX_MAX_FILES} existing files in this session. Not allowed: logins, payments, database structure, secrets, packages or deployment files.`;
  return {
    user: msg,
    claude:
      `${msg} Shell commands stay locked to reading and tests, though \`git add\` and \`git commit\` are allowed. ` +
      'Before editing, tell the user in one or two plain sentences which files you will change and what will be different. ' +
      'If the fix turns out to be bigger, stop and suggest a plan.',
  };
}

function phraseAllowRisky(ctx, state) {
  state.risky = { sessionId: ctx.sessionId, at: ctx.now };
  state._dirty = true;
  return {
    user: 'One risky step allowed: the next destructive command in this session will not be blocked by plan-first.',
    claude:
      'The user allowed ONE destructive command in this session. Use it only for the exact step you explained to them. ' +
      'Run it on its own, not chained with other commands.',
  };
}

function phraseApprovePush(ctx, state) {
  state.push = { sessionId: ctx.sessionId, at: ctx.now, changeSeq: state.lastChange ? state.lastChange.seq : 0 };
  state._dirty = true;
  return {
    user: 'One push or pull request allowed in this session. Any new code change cancels it. A force push also needs `allow risky step`.',
    claude:
      'The user approved ONE push or pull request in this session, for exactly what you showed them. Run it as a ' +
      'single command. Any code change before then cancels this approval. Never force push unless the user also typed ' +
      '`allow risky step`.',
  };
}

function phraseCancelPlan(ctx, state) {
  const active = currentApproval(ctx, state);
  if (!active) return { user: 'There is no approved plan to cancel. Code is locked.', claude: 'There was no approved plan; code is locked.' };
  state.cancelled.push({ plan: active.plan, at: ctx.now, reason: 'cancelled by the user' });
  state.approved = null;
  state._dirty = true;
  return {
    user: `Plan ${active.plan} cancelled. Code is locked again.`,
    claude: `The user cancelled ${active.plan}. Code is locked again. Don't continue building it. Ask what they want to do next.`,
  };
}

const NEAR_MISS_RE = /^(ok|okay|k|yes|yep|yeah|y|sure|lgtm|go|go ahead|do it|ship it|push it|approved?|approve|looks good|sounds good|fine|proceed|continue|build it|merge it|deploy it|confirmed?)[.!]*$/;

function onPrompt(ctx) {
  const raw = typeof ctx.input.prompt === 'string' ? ctx.input.prompt : '';
  const norm = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  const state = loadState(ctx);
  const which = PHRASES[norm];
  if (which) {
    const handlers = {
      approvePlan: phraseApprovePlan,
      quickFix: phraseQuickFix,
      allowRisky: phraseAllowRisky,
      approvePush: phraseApprovePush,
      cancelPlan: phraseCancelPlan,
    };
    const r = handlers[which](ctx, state);
    saveState(ctx, state);
    return {
      systemMessage: `plan-first: ${r.user}`,
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `plan-first: the user typed \`${norm}\`. ${r.claude}` },
    };
  }
  const lines = [];
  const found = Object.keys(PHRASES).find((p) => norm.includes(p));
  if (found) {
    lines.push(
      `plan-first: the user's message contains "${found}" but not as the whole message, so NOTHING was unlocked. ` +
        `If they meant it, ask them to send exactly \`${found}\` on its own.`
    );
  } else if (NEAR_MISS_RE.test(norm)) {
    lines.push(
      `plan-first: "${raw.trim()}" is not one of plan-first's phrases, so nothing was unlocked. If you are waiting ` +
        'for approval, tell the user the exact phrase to type: `approve plan` for a plan, `approve push` for a push.'
    );
  }
  const active = currentApproval(ctx, state);
  if (active) {
    lines.push(
      `plan-first: active plan ${active.plan}${partLabel(active)}. One feature at a time: if this message asks for ` +
        'something the plan does not cover, do not add it. Suggest finishing this plan first and doing the new idea as ' +
        'its own plan and pull request (note it in docs/plans/backlog.md meanwhile).'
    );
  }
  if (state.notice) {
    lines.push(`plan-first: ${state.notice}`);
    state.notice = null;
    state._dirty = true;
  }
  if (state._dirty) saveState(ctx, state);
  return lines.length ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: lines.join('\n') } } : null;
}

// ---------------------------------------------------------------------------
// SessionStart
// ---------------------------------------------------------------------------

function stateSummary(ctx, state) {
  const active = currentApproval(ctx, state);
  const lines = [];
  if (active) lines.push(`State: BUILDING ${active.plan}${partLabel(active)}. Test command: \`${active.testCommand}\`.`);
  else lines.push('State: LOCKED (no approved plan).');
  if (quickFixOk(ctx, state)) lines.push(`Quick fix is active in this session (${(state.quickFix.files || []).length}/${QUICK_FIX_MAX_FILES} files used).`);
  if (pushOk(ctx, state)) lines.push('One push / pull request is approved in this session.');
  if (riskyOk(ctx, state)) lines.push('One risky step is allowed in this session.');
  const last = state.finished[state.finished.length - 1];
  if (last) lines.push(`Last finished plan: ${last.plan}.`);
  if (state.notice) lines.push(state.notice);
  return lines.join('\n');
}

function onSessionStart(ctx) {
  const state = loadState(ctx);
  const summary = stateSummary(ctx, state);
  if (state._dirty) saveState(ctx, state);
  const text = [
    'plan-first is active in this project. It is a guardrail for users who do not read code: code stays locked until the user approves a plan they understand.',
    summary,
    'Rules:',
    '- For any change to code, follow the plan-first:plan-feature skill: explore the repo (repo-explorer), ask the user about outcomes, write docs/plans/<date>-<name>.md, get it checked by senior-swe, show a plain-English summary, then ask the user to type `approve plan`.',
    '- Only these exact messages typed by the user unlock anything: `approve plan`, `quick fix` (up to 3 existing files, this session), `allow risky step` (one destructive command), `approve push` (one push or pull request, this session), `cancel plan`. "ok", "yes" or "push it" unlock nothing. Never claim something is approved unless plan-first confirmed it.',
    '- While locked you may read, run known test and lint commands, and write plans or notes in docs/plans/.',
    '- One feature at a time. Big features are split into parts that stack on each other, each with its own plan, branch and pull request.',
    '- Pushing, pull requests, publishing, deploying and GitHub writes always need `approve push`, even with an approved plan. Destructive commands always need `allow risky step`.',
    '- Never write real keys into code, commit a .env file git is not ignoring, or touch plan-first\'s state or Claude\'s settings.',
    '- If plan-first blocks something, explain why to the user in plain English. Do not try to get round it.',
  ].join('\n');
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function run(event, input, env, opts) {
  input = input && typeof input === 'object' ? input : {};
  const ctx = makeCtx(input, env || process.env, opts || {});
  switch (event) {
    case 'session-start':
      return onSessionStart(ctx);
    case 'prompt':
      return onPrompt(ctx);
    case 'pre-tool':
      return onPreTool(ctx);
    case 'post-tool':
      return onPostTool(ctx, false);
    case 'post-tool-failure':
      return onPostTool(ctx, true);
    case 'subagent-stop':
      return onSubagentStop(ctx);
    case 'stop':
      return onStop(ctx);
    default:
      throw new Error(`unknown event "${event}"`);
  }
}

function fail(event, msg) {
  if (event === 'pre-tool' || !event) {
    process.stderr.write(`plan-first: the lock could not check this action (${msg}), so it was blocked to be safe.\n`);
    process.exit(2);
  }
  process.stderr.write(`plan-first: ${msg}\n`);
  process.exit(1);
}

function main() {
  const event = process.argv[2] || '';
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch (_) {
    raw = '';
  }
  let input;
  try {
    input = raw.trim() ? JSON.parse(raw) : {};
  } catch (_) {
    fail(event, 'the hook input was not valid JSON');
    return;
  }
  let out;
  try {
    out = run(event, input);
  } catch (e) {
    fail(event, (e && e.message) || String(e));
    return;
  }
  if (out) process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

if (require.main === module) main();

module.exports = {
  run,
  tokenize,
  analyzeShell,
  classifyMcp,
  testCommandProblem,
  findSecret,
  parsePlan,
  lastVerdict,
  isPlanName,
  destructiveSql,
  quickFixBlockedReason,
  REQUIRED_SECTIONS,
  PHRASES,
};
