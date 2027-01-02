import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert';
import {
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  getUsernameValidationError,
  isValidUsername,
  normalizeDisplayUsername,
  normalizeUsername,
} from './username-rules.js';
import { getPublicBetterAuthMeta, mapBetterAuthUser } from './index.js';
import { isEmailTransportConfigured } from './email.js';

describe('Better Auth Username Rules & Helpers', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('normalizes username and displayUsername properly', () => {
    assert.strictEqual(normalizeUsername('  Ada_Lovelace  '), 'ada_lovelace');
    assert.strictEqual(normalizeDisplayUsername('  Ada_Lovelace  '), 'Ada_Lovelace');
  });

  it('validates username length, charset, edge characters, dots, and reserved handles', () => {
    assert.strictEqual(isValidUsername('ada_lovelace'), true);
    assert.strictEqual(isValidUsername('Ada.123'), true);
    assert.strictEqual(isValidUsername('a'.repeat(USERNAME_MIN_LENGTH)), true);
    assert.strictEqual(isValidUsername('a'.repeat(USERNAME_MAX_LENGTH)), true);

    assert.strictEqual(isValidUsername('ab'), false);
    assert.strictEqual(isValidUsername('a'.repeat(USERNAME_MAX_LENGTH + 1)), false);
    assert.strictEqual(isValidUsername('_ada'), false);
    assert.strictEqual(isValidUsername('ada_'), false);
    assert.strictEqual(isValidUsername('.ada'), false);
    assert.strictEqual(isValidUsername('ada.'), false);
    assert.strictEqual(isValidUsername('ada..lovelace'), false);
    assert.strictEqual(isValidUsername('ada@example'), false);
    assert.strictEqual(isValidUsername('ada lovelace'), false);
    assert.strictEqual(isValidUsername('admin'), false);
    assert.strictEqual(isValidUsername('LabRepo'), false);

    assert.match(getUsernameValidationError('admin') || '', /reserved/i);
    assert.match(getUsernameValidationError('a..b') || '', /consecutive dots/i);
  });

  it('maps Better Auth users with distinct username/displayName and redacts email for peers', () => {
    const publicUser = mapBetterAuthUser(
      {
        id: 'u_1',
        name: 'Ada Lovelace',
        username: 'ada_lovelace',
        displayUsername: 'Ada_Lovelace',
        email: 'ada@example.com',
        emailVerified: true,
        image: 'https://example.com/ada.png',
        role: 'user',
      },
      false
    );
    assert.strictEqual(publicUser.username, 'ada_lovelace');
    assert.strictEqual(publicUser.displayUsername, 'Ada_Lovelace');
    assert.strictEqual(publicUser.displayName, 'Ada Lovelace');
    assert.strictEqual(publicUser.email, undefined);
    assert.strictEqual(publicUser.emailVerified, undefined);

    const privateUser = mapBetterAuthUser(
      {
        id: 'u_1',
        name: 'Ada Lovelace',
        username: 'ada_lovelace',
        displayUsername: 'Ada_Lovelace',
        email: 'ada@example.com',
        emailVerified: false,
      },
      true
    );
    assert.strictEqual(privateUser.email, 'ada@example.com');
    assert.strictEqual(privateUser.emailVerified, false);

    const legacyUser = mapBetterAuthUser({ id: 'u_2', name: 'Grace Hopper' }, false);
    assert.strictEqual(legacyUser.username, 'Grace Hopper');
    assert.strictEqual(legacyUser.displayName, 'Grace Hopper');
  });

  it('derives OAuth and Resend availability cleanly from env vars without leaking secrets', () => {
    delete process.env.GOOGLE_AUTH_CLIENT_ID;
    delete process.env.GOOGLE_AUTH_CLIENT_SECRET;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;
    delete process.env.GITHUB_AUTH_CLIENT_ID;
    delete process.env.GITHUB_AUTH_CLIENT_SECRET;
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM;

    assert.strictEqual(isEmailTransportConfigured(), false);
    const metaOff = getPublicBetterAuthMeta();
    assert.deepStrictEqual(metaOff.social, { google: false, github: false });
    assert.strictEqual(metaOff.emailConfigured, false);

    process.env.GOOGLE_AUTH_CLIENT_ID = 'gid';
    process.env.GOOGLE_AUTH_CLIENT_SECRET = 'gsecret';
    process.env.GITHUB_CLIENT_ID = 'ghid';
    process.env.GITHUB_CLIENT_SECRET = 'ghsecret';
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.RESEND_FROM = 'labrepo <no-reply@example.com>';

    const metaOn = getPublicBetterAuthMeta();
    assert.deepStrictEqual(metaOn.social, { google: true, github: true });
    assert.strictEqual(metaOn.emailConfigured, true);

    process.env.GOOGLE_AUTH_ENABLED = 'false';
    const metaDisabled = getPublicBetterAuthMeta();
    assert.deepStrictEqual(metaDisabled.social, { google: false, github: true });
  });
});
