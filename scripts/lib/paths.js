'use strict';
/** Which files and paths are protected, plan docs, temporary, or off-limits for a quick fix. */

const path = require('path');
const { PLAN_DOC_RE } = require('./constants');
const { isInside, realish, toPosix } = require('./util');

const ENV_FILE_RE = /(^|\/)\.env(rc)?(\.[\w.-]+)?$/i;

const ENV_SAFE_RE = /\.(example|sample|template|dist|defaults?|schema)$/i;

function isEnvFile(p) {
  const s = toPosix(String(p));
  return ENV_FILE_RE.test(s) && !ENV_SAFE_RE.test(s);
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

module.exports = {
  isEnvFile,
  isProtectedPath,
  mentionsDataDir,
  mentionsSettings,
  quickFixBlockedReason,
  relInProject,
  isTmpTarget,
  isPlanDirTarget,
  isPlanDocTarget,
};
