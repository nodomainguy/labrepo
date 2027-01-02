import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import {
  computeNextBackupAt,
  isBackupFileEntry,
  isBackupFrequency,
  parseStorageKeyToHierarchy,
  readAndValidateBackupSqliteFile,
  writeBackupSqliteFile,
  type BackupPayload,
} from './backup.service.js';

test('computeNextBackupAt and isBackupFrequency handle all schedules', () => {
  const base = '2027-01-01T00:00:00.000Z';
  assert.equal(isBackupFrequency('manual'), true);
  assert.equal(isBackupFrequency('daily'), true);
  assert.equal(isBackupFrequency('weekly'), true);
  assert.equal(isBackupFrequency('monthly'), true);
  assert.equal(isBackupFrequency('hourly'), false);

  assert.equal(computeNextBackupAt('manual', base), null);
  assert.equal(computeNextBackupAt('daily', base), '2027-01-02T00:00:00.000Z');
  assert.equal(computeNextBackupAt('weekly', base), '2027-01-08T00:00:00.000Z');
  assert.equal(computeNextBackupAt('monthly', base), '2027-01-31T00:00:00.000Z');
});

test('writeBackupSqliteFile and readAndValidateBackupSqliteFile round-trip cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'labrepo-backup-test-'));
  const dbPath = path.join(tmpDir, 'labrepo-backup.sqlite');

  try {
    const payload: BackupPayload = {
      meta: {
        schemaVersion: '1',
        app: 'labrepo',
        createdAt: '2027-01-02T06:00:00.000Z',
        sourceUserId: 'old_user_1',
        sourceGdriveEmail: 'student@example.edu',
        backupFrequency: 'weekly',
        sessionCount: 1,
        subjectCount: 1,
        workCount: 1,
        fileCount: 2,
        totalSizeBytes: 3072,
      },
      sessions: [
        {
          id: 10,
          name: '2026-27',
          autoDelete: 0,
          autoDeleteDate: null,
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      ],
      subjects: [
        {
          id: 20,
          sessionId: 10,
          name: 'OS Lab',
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      ],
      works: [
        {
          id: 30,
          subjectId: 20,
          title: 'Lab 1',
          createdAt: '2027-01-01T00:00:00.000Z',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      ],
      files: [
        {
          id: 40,
          workId: 30,
          filename: 'sched.c',
          sanitizedFilename: 'sched.c',
          extension: 'c',
          sizeBytes: 1024,
          storageKey: 'old_user_1/2026-27/OS Lab/Lab 1/sched.c',
          gdriveFileId: 'drive-id-1',
          contentType: 'text/x-c',
          createdAt: '2027-01-01T00:00:00.000Z',
        },
        {
          id: 41,
          workId: 30,
          filename: 'report.pdf',
          sanitizedFilename: 'report.pdf',
          extension: 'pdf',
          sizeBytes: 2048,
          storageKey: 'old_user_1/2026-27/OS Lab/Lab 1/report.pdf',
          gdriveFileId: null,
          contentType: 'application/pdf',
          createdAt: '2027-01-01T00:00:00.000Z',
        },
      ],
    };

    writeBackupSqliteFile(dbPath, payload);
    const parsed = readAndValidateBackupSqliteFile(dbPath);

    assert.equal(parsed.meta.app, 'labrepo');
    assert.equal(parsed.meta.sourceUserId, 'old_user_1');
    assert.equal(parsed.meta.backupFrequency, 'weekly');
    assert.equal(parsed.meta.fileCount, 2);
    assert.equal(parsed.meta.totalSizeBytes, 3072);
    assert.equal(parsed.files[0].gdriveFileId, 'drive-id-1');
    assert.equal(parsed.files[1].gdriveFileId, null);
    assert.equal(parsed.files[0].storageKey, 'old_user_1/2026-27/OS Lab/Lab 1/sched.c');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readAndValidateBackupSqliteFile rejects non-SQLite, wrong app, and wrong schema version', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'labrepo-backup-bad-'));

  try {
    const fakePath = path.join(tmpDir, 'fake.sqlite');
    fs.writeFileSync(fakePath, 'definitely not a sqlite database');
    assert.throws(() => readAndValidateBackupSqliteFile(fakePath), /valid SQLite/i);

    const wrongAppPath = path.join(tmpDir, 'wrong-app.sqlite');
    const db = new Database(wrongAppPath);
    db.exec(`
      CREATE TABLE backup_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE academic_sessions (id INTEGER PRIMARY KEY);
      CREATE TABLE subjects (id INTEGER PRIMARY KEY);
      CREATE TABLE works (id INTEGER PRIMARY KEY);
      CREATE TABLE files (id INTEGER PRIMARY KEY);
      INSERT INTO backup_meta VALUES ('app', 'other-app');
      INSERT INTO backup_meta VALUES ('schema_version', '1');
    `);
    db.close();
    assert.throws(() => readAndValidateBackupSqliteFile(wrongAppPath), /does not belong/i);

    const badVersionPath = path.join(tmpDir, 'bad-version.sqlite');
    const db2 = new Database(badVersionPath);
    db2.exec(`
      CREATE TABLE backup_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE academic_sessions (id INTEGER PRIMARY KEY);
      CREATE TABLE subjects (id INTEGER PRIMARY KEY);
      CREATE TABLE works (id INTEGER PRIMARY KEY);
      CREATE TABLE files (id INTEGER PRIMARY KEY);
      INSERT INTO backup_meta VALUES ('app', 'labrepo');
      INSERT INTO backup_meta VALUES ('schema_version', '99');
    `);
    db2.close();
    assert.throws(() => readAndValidateBackupSqliteFile(badVersionPath), /schema version/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseStorageKeyToHierarchy and isBackupFileEntry handle standard and _Circles paths', () => {
  assert.equal(parseStorageKeyToHierarchy('labrepo-backup.sqlite'), null);
  assert.deepEqual(parseStorageKeyToHierarchy('u1/2026/DSA/Lab 1/main.py'), {
    sessionName: '2026',
    subjectName: 'DSA',
    workTitle: 'Lab 1',
    filename: 'main.py',
  });
  assert.deepEqual(parseStorageKeyToHierarchy('u1/_Circles/alice/notes.pdf'), {
    sessionName: '_Circles',
    subjectName: 'alice',
    workTitle: 'Files',
    filename: 'notes.pdf',
  });

  assert.equal(
    isBackupFileEntry({ id: '1', name: 'labrepo-backup.sqlite', mimeType: 'application/x-sqlite3', size: 10 }),
    true,
  );
  assert.equal(
    isBackupFileEntry({
      id: '2',
      name: 'renamed.sqlite',
      mimeType: 'application/x-sqlite3',
      size: 10,
      appProperties: { labrepoBackup: 'true' },
    }),
    true,
  );
  assert.equal(
    isBackupFileEntry({ id: '3', name: 'u1/2026/DSA/Lab 1/main.py', mimeType: 'text/x-python', size: 10 }),
    false,
  );
});
