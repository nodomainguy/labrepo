import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'stream';
import {
  readStoragePreviewText,
  verifyDriveFileMatchesPending,
} from './upload.service.js';
import type { StorageAdapter, VerifiedDriveFile } from '../storage/adapter.js';

const basePending = {
  id: 'upload-123',
  storageKey: 'u1/s1/sub1/w1/lab.pdf',
  gdriveFolderId: 'folder-abc',
  existingDriveFileId: null as string | null,
  maxAllowedBytes: 1024,
};

const baseDriveFile: VerifiedDriveFile = {
  id: 'drive-file-1',
  name: 'u1/s1/sub1/w1/lab.pdf',
  size: 512,
  mimeType: 'application/pdf',
  parents: ['folder-abc'],
  trashed: false,
  appProperties: { labrepoUploadId: 'upload-123' },
};

test('verifyDriveFileMatchesPending accepts matching file and rejects tampering', () => {
  assert.deepEqual(verifyDriveFileMatchesPending(baseDriveFile, basePending), { valid: true });

  assert.equal(
    verifyDriveFileMatchesPending({ ...baseDriveFile, trashed: true }, basePending).valid,
    false,
  );
  assert.equal(
    verifyDriveFileMatchesPending({ ...baseDriveFile, name: 'other.pdf' }, basePending).valid,
    false,
  );
  assert.equal(
    verifyDriveFileMatchesPending({ ...baseDriveFile, parents: ['other-folder'] }, basePending).valid,
    false,
  );
  assert.equal(
    verifyDriveFileMatchesPending(
      { ...baseDriveFile, appProperties: { labrepoUploadId: 'different' } },
      basePending,
    ).valid,
    false,
  );
  assert.equal(
    verifyDriveFileMatchesPending({ ...baseDriveFile, size: 2048 }, basePending).valid,
    false,
  );
  assert.equal(
    verifyDriveFileMatchesPending(baseDriveFile, { ...basePending, existingDriveFileId: 'drive-file-9' }).valid,
    false,
  );
  assert.equal(
    verifyDriveFileMatchesPending(baseDriveFile, { ...basePending, existingDriveFileId: 'drive-file-1' }).valid,
    true,
  );
});

test('readStoragePreviewText enforces maxBytes cap while streaming', async () => {
  const fakeStorage: StorageAdapter = {
    async upload() {},
    async download() {
      return { data: Buffer.from(''), contentType: 'text/plain' };
    },
    async downloadStream(_key) {
      return {
        stream: Readable.from(['hello ', 'world']),
        contentType: 'text/plain',
        acceptRanges: true,
        statusCode: 200,
      };
    },
    async delete() {},
    async exists() {
      return true;
    },
    async list() {
      return [];
    },
  };

  const ok = await readStoragePreviewText({
    storage: fakeStorage,
    storageKey: 'a.txt',
    maxBytes: 20,
  });
  assert.deepEqual(ok, { content: 'hello world' });

  const tooLarge = await readStoragePreviewText({
    storage: fakeStorage,
    storageKey: 'a.txt',
    maxBytes: 5,
  });
  assert.deepEqual(tooLarge, { tooLarge: true });
});
