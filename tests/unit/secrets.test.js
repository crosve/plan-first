'use strict';
/** Unit tests for scripts/lib/secrets.js (fake keys are assembled at runtime) */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { lib, fake } = require('../helpers');

const { findSecret } = lib('secrets');
const jwt = (payload) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${'s'.repeat(43)}`;

describe('secrets.js', () => {
  test('recognises real-looking keys', () => {
    for (const [label, make] of Object.entries(fake)) assert.ok(findSecret(`x = "${make()}"`), label);
    const more = {
      'AWS secret': 'aws_secret_access_key = ' + 'A'.repeat(40),
      'GitHub fine-grained': 'github_pat_' + 'a'.repeat(60),
      GitLab: 'glpat-' + 'a'.repeat(20),
      Slack: 'xoxb-' + '1'.repeat(12),
      OpenAI: 'sk-' + 'proj-' + 'a'.repeat(40),
      Google: 'AIza' + 'a'.repeat(35),
      SendGrid: 'SG.' + 'a'.repeat(22) + '.' + 'b'.repeat(43),
      npm: 'npm_' + 'a'.repeat(36),
      'Hugging Face': 'hf_' + 'a'.repeat(34),
      'Slack webhook': 'https://hooks.slack.com/services/T0123456/B0123456/' + 'a'.repeat(24),
      'service-role JWT': jwt({ role: 'service_role' }),
    };
    for (const [label, key] of Object.entries(more)) assert.ok(findSecret(key), label);
  });

  test('ignores placeholders, public keys and ordinary text', () => {
    for (const s of ['AKIAIOSFODNN7EXAMPLE', 'sk_' + 'live_your_key_here_xxxxxxxxxxxx', 'ghp_' + 'x'.repeat(36).replace(/x/g, 'X').replace(/^XXXX/, 'xxxx'), jwt({ role: 'anon' }), 'eyJ.not.a.jwt', 'the risk-assessment-document', '', null]) {
      assert.equal(findSecret(s), null, String(s));
    }
  });
});
