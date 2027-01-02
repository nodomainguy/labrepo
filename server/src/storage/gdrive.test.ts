import test from 'node:test';
import assert from 'node:assert/strict';
import { GoogleDriveStorageAdapter } from './gdrive.js';

function createFakeOAuthClient() {
  return {
    async getAccessToken() {
      return { token: 'fake-access-token' };
    },
  } as any;
}

test('GoogleDriveStorageAdapter initResumableUpload handles POST, PATCH (no parents), and 404 fallback', async () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: any }> = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: any, init: any) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url, method: init?.method, headers: init?.headers || {}, body });

    if (init?.method === 'PATCH' && url.includes('missing-id')) {
      return new Response('not found', { status: 404 });
    }
    return new Response(null, {
      status: 200,
      headers: {
        location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc123',
      },
    });
  }) as typeof fetch;

  try {
    const adapter = new GoogleDriveStorageAdapter(createFakeOAuthClient());

    const created = await adapter.initResumableUpload({
      key: 'u1/s1/sub/w/a.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1234,
      origin: 'https://labrepo.app',
      uploadId: 'up-1',
      folderId: 'root-folder-1',
    });
    assert.equal(created.existingFileId, null);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers.Origin, 'https://labrepo.app');
    assert.equal(calls[0].headers['X-Upload-Content-Type'], 'application/pdf');
    assert.equal(calls[0].headers['X-Upload-Content-Length'], '1234');
    assert.deepEqual(calls[0].body.parents, ['root-folder-1']);
    assert.equal(calls[0].body.appProperties.labrepoUploadId, 'up-1');

    const patched = await adapter.initResumableUpload({
      key: 'u1/s1/sub/w/a.pdf',
      contentType: 'application/pdf',
      sizeBytes: 456,
      origin: 'https://labrepo.app',
      uploadId: 'up-2',
      folderId: 'root-folder-1',
      existingFileId: 'existing-id',
    });
    assert.equal(patched.existingFileId, 'existing-id');
    assert.equal(calls[1].method, 'PATCH');
    assert.equal(calls[1].body.parents, undefined);

    const fallback = await adapter.initResumableUpload({
      key: 'u1/s1/sub/w/a.pdf',
      contentType: 'application/pdf',
      sizeBytes: 456,
      origin: 'https://labrepo.app',
      uploadId: 'up-3',
      folderId: 'root-folder-1',
      existingFileId: 'missing-id',
    });
    assert.equal(fallback.existingFileId, null);
    assert.equal(calls[2].method, 'PATCH');
    assert.equal(calls[3].method, 'POST');
    assert.deepEqual(calls[3].body.parents, ['root-folder-1']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GoogleDriveStorageAdapter getResumableUploadStatus parses 200, 308, and 404', async () => {
  const originalFetch = globalThis.fetch;
  let nextResponse = () => new Response('', { status: 404 });
  globalThis.fetch = (async () => nextResponse()) as typeof fetch;

  try {
    const adapter = new GoogleDriveStorageAdapter(createFakeOAuthClient());
    const sessionUri = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=xyz';

    nextResponse = () =>
      new Response(
        JSON.stringify({
          id: 'df-1',
          name: 'u1/a.py',
          size: '42',
          mimeType: 'text/x-python',
          parents: ['root-1'],
          trashed: false,
          appProperties: { labrepoUploadId: 'up-1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const done = await adapter.getResumableUploadStatus({ sessionUri, totalSizeBytes: 42 });
    assert.equal(done.status, 'completed');
    if (done.status === 'completed') {
      assert.equal(done.file.id, 'df-1');
      assert.equal(done.file.size, 42);
    }

    nextResponse = () =>
      new Response(null, { status: 308, headers: { range: 'bytes=0-1023' } });
    const partial = await adapter.getResumableUploadStatus({ sessionUri, totalSizeBytes: 2048 });
    assert.deepEqual(partial, { status: 'incomplete', bytesReceived: 1024 });

    nextResponse = () => new Response(null, { status: 404 });
    const expired = await adapter.getResumableUploadStatus({ sessionUri, totalSizeBytes: 2048 });
    assert.deepEqual(expired, { status: 'expired' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
