import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { MockS3Adapter } from './mock-s3.js';

async function streamToString(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of stream) {
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  }
  return Buffer.concat(chunks).toString('utf-8');
}

test('MockS3Adapter supports uploadStream, downloadStream, and byte ranges', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'labrepo-mocks3-test-'));
  try {
    const adapter = new MockS3Adapter(tmpDir);
    await adapter.uploadStream('user/session/file.txt', Readable.from(['hello world']), 'text/plain');

    const full = await adapter.downloadStream('user/session/file.txt');
    assert.equal(full.statusCode, 200);
    assert.equal(full.contentType, 'text/plain');
    assert.equal(full.contentLength, 11);
    assert.equal(await streamToString(full.stream), 'hello world');

    const partial = await adapter.downloadStream('user/session/file.txt', {
      rangeHeader: 'bytes=6-10',
    });
    assert.equal(partial.statusCode, 206);
    assert.equal(partial.contentRange, 'bytes 6-10/11');
    assert.equal(partial.contentLength, 5);
    assert.equal(await streamToString(partial.stream), 'world');

    await assert.rejects(
      () => adapter.downloadStream('user/session/file.txt', { rangeHeader: 'bytes=20-30' }),
      (err: any) => err.statusCode === 416,
    );

    await assert.rejects(
      () => adapter.uploadStream('../escape.txt', Readable.from(['x']), 'text/plain'),
      /path traversal/i,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MockS3Adapter handles zero-byte files cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'labrepo-mocks3-empty-'));
  try {
    const adapter = new MockS3Adapter(tmpDir);
    await adapter.uploadStream('user/empty.txt', Readable.from([]), 'text/plain');

    const full = await adapter.downloadStream('user/empty.txt');
    assert.equal(full.statusCode, 200);
    assert.equal(full.contentLength, 0);
    assert.equal(await streamToString(full.stream), '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
