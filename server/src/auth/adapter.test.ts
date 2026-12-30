import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import {
  extractBearerOrQueryToken,
  isConfiguredAdminId,
  parseCookieHeader,
  resolveConfiguredProviderName,
} from './adapter.js';
import { DevAuthProvider, DEV_TEST_USER_ID, getDevAdminId } from './providers/dev.js';
import { ClerkAuthProvider } from './providers/clerk.js';

describe('Auth Adapter Contracts & Provider Resolution', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.AUTH_PROVIDER;
    delete process.env.ENV;
    delete process.env.ADMIN_USER_ID;
    delete process.env.CLERK_ADMIN_USER_ID;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('resolves AUTH_PROVIDER with backwards-compatible defaults', () => {
    assert.strictEqual(resolveConfiguredProviderName({}), 'clerk');
    assert.strictEqual(resolveConfiguredProviderName({ ENV: 'development' }), 'dev');
    assert.strictEqual(
      resolveConfiguredProviderName({ ENV: 'development', AUTH_PROVIDER: 'better-auth' }),
      'better-auth'
    );
    assert.strictEqual(
      resolveConfiguredProviderName({ ENV: 'production', AUTH_PROVIDER: 'better-auth' }),
      'better-auth'
    );
    assert.strictEqual(resolveConfiguredProviderName({ AUTH_PROVIDER: 'CLERK' }), 'clerk');
    assert.throws(() => resolveConfiguredProviderName({ AUTH_PROVIDER: 'unknown' }));
  });

  it('extracts bearer, handshake, and query tokens safely', () => {
    assert.strictEqual(
      extractBearerOrQueryToken({ headers: { authorization: 'Bearer tok_123' } }),
      'tok_123'
    );
    assert.strictEqual(
      extractBearerOrQueryToken({ headers: {}, handshakeAuth: { token: 'ws_tok' } }),
      'ws_tok'
    );
    assert.strictEqual(
      extractBearerOrQueryToken({ headers: {}, query: { token: 'q_tok' } }),
      'q_tok'
    );
    assert.strictEqual(
      extractBearerOrQueryToken({ headers: { authorization: 'Bearer null' } }),
      undefined
    );
    assert.strictEqual(
      extractBearerOrQueryToken({ headers: {}, query: { token: 'undefined' } }),
      undefined
    );
  });

  it('parses cookie headers correctly', () => {
    const cookies = parseCookieHeader('foo=bar; devmode_role=testuser; encoded=a%20b');
    assert.deepStrictEqual(cookies, {
      foo: 'bar',
      devmode_role: 'testuser',
      encoded: 'a b',
    });
  });

  it('checks configured admin IDs across ADMIN_USER_ID and legacy CLERK_ADMIN_USER_ID', () => {
    process.env.ADMIN_USER_ID = 'admin_1';
    process.env.CLERK_ADMIN_USER_ID = 'admin_2';
    assert.strictEqual(isConfiguredAdminId('admin_1'), true);
    assert.strictEqual(isConfiguredAdminId('admin_2'), true);
    assert.strictEqual(isConfiguredAdminId('user_9'), false);
  });

  it('DevAuthProvider resolves devadmin and testuser cookies and redacts email in listUsers', async () => {
    const dev = new DevAuthProvider();
    const adminSession = await dev.authenticate({ headers: { cookie: 'devmode_role=devadmin' } });
    assert.strictEqual(adminSession?.userId, getDevAdminId());
    assert.strictEqual(await dev.isAdmin(adminSession!.userId), true);

    const testSession = await dev.authenticate({ headers: { cookie: 'devmode_role=testuser' } });
    assert.strictEqual(testSession?.userId, DEV_TEST_USER_ID);
    assert.strictEqual(await dev.isAdmin(testSession!.userId), false);

    const listed = await dev.listUsers({ query: 'test' });
    assert.strictEqual(listed.length, 1);
    assert.strictEqual(listed[0].id, DEV_TEST_USER_ID);
    assert.strictEqual(listed[0].email, undefined);
  });

  it('ClerkAuthProvider returns null when no token is provided', async () => {
    const clerk = new ClerkAuthProvider();
    assert.strictEqual(clerk.usesBearerToken, true);
    assert.strictEqual(await clerk.authenticate({ headers: {} }), null);
  });
});
