import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContentDisposition, parseRangeHeader } from './adapter.js';

test('parseRangeHeader handles standard, open-ended, suffix, and invalid ranges', () => {
  assert.equal(parseRangeHeader(undefined, 100), null);
  assert.deepEqual(parseRangeHeader('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRangeHeader('bytes=50-', 100), { start: 50, end: 99 });
  assert.deepEqual(parseRangeHeader('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRangeHeader('bytes=-500', 100), { start: 0, end: 99 });
  assert.deepEqual(parseRangeHeader('bytes=90-500', 100), { start: 90, end: 99 });

  assert.equal(parseRangeHeader('bytes=100-120', 100), 'invalid');
  assert.equal(parseRangeHeader('bytes=50-20', 100), 'invalid');
  assert.equal(parseRangeHeader('bytes=0-0', 0), 'invalid');
  assert.equal(parseRangeHeader('bytes=-0', 100), 'invalid');
  assert.equal(parseRangeHeader('bytes=-', 100), 'invalid');
  assert.equal(parseRangeHeader('items=0-5', 100), 'invalid');
});

test('buildContentDisposition sanitizes quotes/CRLF and encodes UTF-8 names', () => {
  const header = buildContentDisposition('lab "report"\r\nfinal.pdf', 'attachment');
  assert.ok(header.startsWith('attachment; filename="lab _report___final.pdf"; filename*=UTF-8\'\''));
  assert.ok(!header.includes('\r'));
  assert.ok(!header.includes('\n'));
});
