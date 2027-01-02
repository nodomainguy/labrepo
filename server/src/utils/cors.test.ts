import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOrigin, resolveAllowedUploadOrigin } from './cors.js';

test('normalizeOrigin strips path and trailing slash', () => {
  assert.equal(normalizeOrigin('https://labrepo.app/dashboard/'), 'https://labrepo.app');
  assert.equal(normalizeOrigin('http://localhost:4321'), 'http://localhost:4321');
  assert.equal(normalizeOrigin('null'), null);
  assert.equal(normalizeOrigin('not-a-url'), null);
});

test('resolveAllowedUploadOrigin accepts allowlisted Origin and rejects spoofed ones', () => {
  const allowed = ['https://labrepo.app', 'http://localhost:4321'];

  assert.equal(
    resolveAllowedUploadOrigin({ origin: 'https://labrepo.app' }, allowed),
    'https://labrepo.app',
  );
  assert.equal(
    resolveAllowedUploadOrigin({ origin: 'https://labrepo.app/' }, allowed),
    'https://labrepo.app',
  );
  assert.equal(
    resolveAllowedUploadOrigin({ origin: 'https://evil.labrepo.app' }, allowed),
    null,
  );
  // Present disallowed Origin must NOT fall back to Referer
  assert.equal(
    resolveAllowedUploadOrigin(
      { origin: 'https://evil.example', referer: 'https://labrepo.app/dashboard' },
      allowed,
    ),
    null,
  );
  assert.equal(
    resolveAllowedUploadOrigin({ origin: 'null' }, allowed),
    null,
  );
});

test('resolveAllowedUploadOrigin falls back to Referer when Origin is absent', () => {
  const allowed = ['https://labrepo.app'];
  assert.equal(
    resolveAllowedUploadOrigin({ referer: 'https://labrepo.app/work/12' }, allowed),
    'https://labrepo.app',
  );
  assert.equal(
    resolveAllowedUploadOrigin({ referer: 'https://attacker.example/work/12' }, allowed),
    null,
  );
});
