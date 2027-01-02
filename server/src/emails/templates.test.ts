import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  EMAIL_TEMPLATE_PLACEHOLDERS,
  buildEmailChangeApprovalEmail,
  buildEmailVerificationEmail,
  buildMagicLinkSignInEmail,
} from './templates.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const templatesDir = path.join(__dirname, 'templates');

function assertCommonEmailStructure(html: string, text: string, ctaLabel: string, rawUrl: string) {
  const escapedUrl = rawUrl.replace(/&/g, '&amp;');
  // Email-client compatibility & restrained styling
  assert.match(html, /role="presentation"/);
  assert.match(html, /max-width:600px/);
  assert.match(html, /#D72C2C/);
  assert.match(html, /#F4F4F5/);
  assert.match(html, /v:roundrect/);
  assert.match(html, /labrepo/i);
  assert.match(html, /LabRepo \/ Account Security/);
  assert.ok(!/<script/i.test(html), 'Email HTML must never contain script tags');
  assert.ok(!/linear-gradient|radial-gradient/i.test(html), 'Email HTML must not use gradients');
  assert.ok(html.includes(ctaLabel), `HTML should include CTA "${ctaLabel}"`);
  assert.ok(text.includes(ctaLabel), `Text should include CTA "${ctaLabel}"`);
  assert.ok(html.includes(escapedUrl), 'HTML should include escaped fallback URL');
  assert.ok(text.includes(rawUrl), 'Text should include raw fallback URL');
  assert.match(text, /LabRepo \/ Account Security/);
}

describe('LabRepo Transactional Email Templates', () => {
  it('renders email address change approval with both addresses and explicit two-step note', () => {
    const url = 'https://labrepo.app/api/auth/verify-email?token=abc&callbackURL=/account';
    const result = buildEmailChangeApprovalEmail({
      oldEmail: 'old@example.edu',
      newEmail: 'new@example.edu',
      name: 'Ada <Admin>',
      actionUrl: url,
      expiresIn: '1 hour',
    });

    assert.strictEqual(result.subject, 'Confirm your LabRepo email address change');
    assertCommonEmailStructure(
      result.html,
      result.text,
      'Approve email change',
      url
    );
    assert.ok(result.html.includes('old@example.edu'));
    assert.ok(result.html.includes('new@example.edu'));
    assert.ok(result.text.includes('old@example.edu'));
    assert.ok(result.text.includes('new@example.edu'));
    assert.ok(result.html.includes('Hi Ada &lt;Admin&gt;,'), 'Must HTML-escape user name');
    assert.match(result.html, /separate verification link/i);
    assert.match(result.html, /will not change until the new address has been successfully verified/i);
    assert.match(result.text, /1 hour/);
  });

  it('renders passwordless magic-link sign-in with expiry and sharing warning', () => {
    const url = 'https://labrepo.app/api/auth/magic-link/verify?token=xyz';
    const result = buildMagicLinkSignInEmail({
      userEmail: 'student@example.edu',
      actionUrl: url,
      expiresIn: '15 minutes',
    });

    assert.strictEqual(result.subject, 'Your secure LabRepo sign-in link');
    assertCommonEmailStructure(result.html, result.text, 'Sign in to LabRepo', url);
    assert.ok(result.html.includes('Hi,'), 'Falls back to generic greeting when name omitted');
    assert.ok(result.html.includes('student@example.edu'));
    assert.match(result.html, /authenticates your session/i);
    assert.match(result.html, /do not forward or share/i);
    assert.match(result.text, /15 minutes/);
    assert.match(result.text, /only be used once/i);
  });

  it('renders email verification explaining ownership and registration completion', () => {
    const url = 'https://labrepo.app/api/auth/verify-email?token=ver123';
    const result = buildEmailVerificationEmail({
      userEmail: 'new.user@example.edu',
      name: 'Grace',
      actionUrl: url,
      expiresIn: '1 hour',
    });

    assert.strictEqual(result.subject, 'Verify your email address for LabRepo');
    assertCommonEmailStructure(result.html, result.text, 'Verify email address', url);
    assert.ok(result.html.includes('Hi Grace,'));
    assert.ok(result.html.includes('new.user@example.edu'));
    assert.match(result.html, /complete your LabRepo account registration/i);
    assert.match(result.html, /confirms that you own it/i);
    assert.match(result.text, /1 hour/);
  });

  it('keeps exported standalone HTML and TXT template files synced with all placeholders', () => {
    const checks = [
      { file: 'email-change-approval', placeholders: EMAIL_TEMPLATE_PLACEHOLDERS.emailChangeApproval },
      { file: 'magic-link-sign-in', placeholders: EMAIL_TEMPLATE_PLACEHOLDERS.magicLinkSignIn },
      { file: 'email-verification', placeholders: EMAIL_TEMPLATE_PLACEHOLDERS.emailVerification },
    ];

    for (const { file, placeholders } of checks) {
      const html = readFileSync(path.join(templatesDir, `${file}.html`), 'utf8');
      const text = readFileSync(path.join(templatesDir, `${file}.txt`), 'utf8');
      for (const ph of placeholders) {
        assert.ok(html.includes(ph), `${file}.html missing placeholder ${ph}`);
        assert.ok(text.includes(ph), `${file}.txt missing placeholder ${ph}`);
      }
    }
  });
});
