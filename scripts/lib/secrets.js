'use strict';
/** Detects real-looking API keys and private keys in text. */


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

module.exports = { findSecret };
