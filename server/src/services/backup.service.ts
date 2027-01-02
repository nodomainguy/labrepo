import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { and, eq, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { getDb } from '../db/runtime.js';
import {
  academicSessions,
  files,
  subjects,
  users,
  userUsageStats,
  works,
} from '../db/schema.js';
import {
  isBackupCapableAdapter,
  type DriveEntryMetadata,
  type StorageAdapter,
} from '../storage/adapter.js';
import { BACKUP_DRIVE_FILENAME } from '../storage/gdrive.js';
import { getGDriveAdapterForUser } from '../storage/resolver.js';
import { writeAuditLog } from './audit.service.js';
import { getExtension, resolveMimeType, sanitizeFilename } from './validation.service.js';

export type BackupFrequency = 'manual' | 'daily' | 'weekly' | 'monthly';

export const BACKUP_SCHEMA_VERSION = '1';
export const MAX_BACKUP_DOWNLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_RESTORE_SESSIONS = 1000;
export const MAX_RESTORE_SUBJECTS = 5000;
export const MAX_RESTORE_WORKS = 20000;
export const MAX_RESTORE_FILES = 50000;

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
const TEMP_BACKUP_DIR = path.join(os.tmpdir(), 'labrepo-backups');

const VALID_FREQUENCIES = new Set<BackupFrequency>(['manual', 'daily', 'weekly', 'monthly']);

export function isBackupFrequency(value: unknown): value is BackupFrequency {
  return typeof value === 'string' && VALID_FREQUENCIES.has(value as BackupFrequency);
}

export function computeNextBackupAt(
  frequency: BackupFrequency,
  fromIso: string = new Date().toISOString(),
): string | null {
  if (frequency === 'manual') return null;
  const baseMs = Date.parse(fromIso);
  const startMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const delta =
    frequency === 'daily'
      ? dayMs
      : frequency === 'weekly'
        ? 7 * dayMs
        : 30 * dayMs;
  return new Date(startMs + delta).toISOString();
}

export function isBackupFileEntry(entry: DriveEntryMetadata): boolean {
  return (
    entry.appProperties?.labrepoBackup === 'true' ||
    entry.name === BACKUP_DRIVE_FILENAME
  );
}

export interface BackupSessionRow {
  id: number;
  name: string;
  autoDelete: number;
  autoDeleteDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BackupSubjectRow {
  id: number;
  sessionId: number;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface BackupWorkRow {
  id: number;
  subjectId: number;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface BackupFileRow {
  id: number;
  workId: number;
  filename: string;
  sanitizedFilename: string;
  extension: string;
  sizeBytes: number;
  storageKey: string;
  gdriveFileId: string | null;
  contentType: string;
  createdAt: string;
}

export interface BackupPayload {
  meta: {
    schemaVersion: string;
    app: string;
    createdAt: string;
    sourceUserId: string;
    sourceGdriveEmail: string | null;
    backupFrequency: BackupFrequency;
    sessionCount: number;
    subjectCount: number;
    workCount: number;
    fileCount: number;
    totalSizeBytes: number;
  };
  sessions: BackupSessionRow[];
  subjects: BackupSubjectRow[];
  works: BackupWorkRow[];
  files: BackupFileRow[];
}

export function writeBackupSqliteFile(outputPath: string, payload: BackupPayload): void {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  if (fs.existsSync(outputPath)) {
    fs.unlinkSync(outputPath);
  }

  const sqlite = new Database(outputPath);
  try {
    sqlite.pragma('journal_mode = DELETE');
    sqlite.pragma('foreign_keys = ON');

    sqlite.exec(`
      CREATE TABLE backup_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE academic_sessions (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        auto_delete INTEGER NOT NULL DEFAULT 0,
        auto_delete_date TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE subjects (
        id INTEGER PRIMARY KEY,
        session_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE works (
        id INTEGER PRIMARY KEY,
        subject_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE files (
        id INTEGER PRIMARY KEY,
        work_id INTEGER NOT NULL,
        filename TEXT NOT NULL,
        sanitized_filename TEXT NOT NULL,
        extension TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        storage_key TEXT NOT NULL,
        gdrive_file_id TEXT,
        content_type TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    const insertMeta = sqlite.prepare('INSERT INTO backup_meta (key, value) VALUES (?, ?)');
    const insertSession = sqlite.prepare(
      'INSERT INTO academic_sessions (id, name, auto_delete, auto_delete_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const insertSubject = sqlite.prepare(
      'INSERT INTO subjects (id, session_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    );
    const insertWork = sqlite.prepare(
      'INSERT INTO works (id, subject_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    );
    const insertFile = sqlite.prepare(
      'INSERT INTO files (id, work_id, filename, sanitized_filename, extension, size_bytes, storage_key, gdrive_file_id, content_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );

    const writeAll = sqlite.transaction(() => {
      const entries: Array<[string, string]> = [
        ['app', payload.meta.app],
        ['schema_version', payload.meta.schemaVersion],
        ['created_at', payload.meta.createdAt],
        ['source_user_id', payload.meta.sourceUserId],
        ['source_gdrive_email', payload.meta.sourceGdriveEmail ?? ''],
        ['backup_frequency', payload.meta.backupFrequency],
        ['session_count', String(payload.meta.sessionCount)],
        ['subject_count', String(payload.meta.subjectCount)],
        ['work_count', String(payload.meta.workCount)],
        ['file_count', String(payload.meta.fileCount)],
        ['total_size_bytes', String(payload.meta.totalSizeBytes)],
      ];
      for (const [k, v] of entries) {
        insertMeta.run(k, v);
      }

      for (const s of payload.sessions) {
        insertSession.run(s.id, s.name, s.autoDelete, s.autoDeleteDate, s.createdAt, s.updatedAt);
      }
      for (const sub of payload.subjects) {
        insertSubject.run(sub.id, sub.sessionId, sub.name, sub.createdAt, sub.updatedAt);
      }
      for (const w of payload.works) {
        insertWork.run(w.id, w.subjectId, w.title, w.createdAt, w.updatedAt);
      }
      for (const f of payload.files) {
        insertFile.run(
          f.id,
          f.workId,
          f.filename,
          f.sanitizedFilename,
          f.extension,
          f.sizeBytes,
          f.storageKey,
          f.gdriveFileId,
          f.contentType,
          f.createdAt,
        );
      }
    });

    writeAll();
  } finally {
    sqlite.close();
  }
}

function assertSqliteMagicHeader(filePath: string): void {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, header, 0, 16, 0);
    if (bytesRead < 16 || !header.equals(SQLITE_MAGIC)) {
      throw Object.assign(
        new Error('Backup file is not a valid SQLite database'),
        { statusCode: 400 },
      );
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function readAndValidateBackupSqliteFile(sqlitePath: string): BackupPayload {
  const stat = fs.statSync(sqlitePath);
  if (stat.size > MAX_BACKUP_DOWNLOAD_BYTES) {
    throw Object.assign(
      new Error(`Backup file exceeds maximum allowed size (${Math.round(MAX_BACKUP_DOWNLOAD_BYTES / (1024 * 1024))} MB)`),
      { statusCode: 400 },
    );
  }
  assertSqliteMagicHeader(sqlitePath);

  const sqlite = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  try {
    const tableRows = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tableRows.map((t) => t.name));

    for (const required of ['backup_meta', 'academic_sessions', 'subjects', 'works', 'files']) {
      if (!tableNames.has(required)) {
        throw Object.assign(
          new Error(`Backup database is missing required table: ${required}`),
          { statusCode: 400 },
        );
      }
    }

    const metaRows = sqlite
      .prepare('SELECT key, value FROM backup_meta')
      .all() as Array<{ key: string; value: string }>;
    const metaMap = new Map(metaRows.map((r) => [String(r.key), String(r.value)]));

    if (metaMap.get('app') !== 'labrepo') {
      throw Object.assign(
        new Error('Backup file does not belong to LabRepo'),
        { statusCode: 400 },
      );
    }
    if (metaMap.get('schema_version') !== BACKUP_SCHEMA_VERSION) {
      throw Object.assign(
        new Error(`Unsupported backup schema version: ${metaMap.get('schema_version') || 'unknown'}`),
        { statusCode: 400 },
      );
    }

    const sessionCount = Number((sqlite.prepare('SELECT COUNT(*) AS c FROM academic_sessions').get() as any)?.c ?? 0);
    const subjectCount = Number((sqlite.prepare('SELECT COUNT(*) AS c FROM subjects').get() as any)?.c ?? 0);
    const workCount = Number((sqlite.prepare('SELECT COUNT(*) AS c FROM works').get() as any)?.c ?? 0);
    const fileCount = Number((sqlite.prepare('SELECT COUNT(*) AS c FROM files').get() as any)?.c ?? 0);

    if (
      sessionCount > MAX_RESTORE_SESSIONS ||
      subjectCount > MAX_RESTORE_SUBJECTS ||
      workCount > MAX_RESTORE_WORKS ||
      fileCount > MAX_RESTORE_FILES
    ) {
      throw Object.assign(
        new Error('Backup file exceeds maximum allowed item counts'),
        { statusCode: 400 },
      );
    }

    const now = new Date().toISOString();
    const rawSessions = sqlite
      .prepare('SELECT id, name, auto_delete, auto_delete_date, created_at, updated_at FROM academic_sessions')
      .all() as any[];
    const rawSubjects = sqlite
      .prepare('SELECT id, session_id, name, created_at, updated_at FROM subjects')
      .all() as any[];
    const rawWorks = sqlite
      .prepare('SELECT id, subject_id, title, created_at, updated_at FROM works')
      .all() as any[];
    const rawFiles = sqlite
      .prepare(
        'SELECT id, work_id, filename, sanitized_filename, extension, size_bytes, storage_key, gdrive_file_id, content_type, created_at FROM files',
      )
      .all() as any[];

    const sessions: BackupSessionRow[] = rawSessions
      .map((s) => ({
        id: Number(s.id),
        name: String(s.name ?? '').trim().slice(0, 200),
        autoDelete: Number(s.auto_delete) ? 1 : 0,
        autoDeleteDate: s.auto_delete_date ? String(s.auto_delete_date).slice(0, 64) : null,
        createdAt: String(s.created_at || now),
        updatedAt: String(s.updated_at || now),
      }))
      .filter((s) => Number.isFinite(s.id) && s.name.length > 0);

    const parsedSubjects: BackupSubjectRow[] = rawSubjects
      .map((s) => ({
        id: Number(s.id),
        sessionId: Number(s.session_id),
        name: String(s.name ?? '').trim().slice(0, 200),
        createdAt: String(s.created_at || now),
        updatedAt: String(s.updated_at || now),
      }))
      .filter((s) => Number.isFinite(s.id) && Number.isFinite(s.sessionId) && s.name.length > 0);

    const parsedWorks: BackupWorkRow[] = rawWorks
      .map((w) => ({
        id: Number(w.id),
        subjectId: Number(w.subject_id),
        title: String(w.title ?? '').trim().slice(0, 250) || now.split('T')[0],
        createdAt: String(w.created_at || now),
        updatedAt: String(w.updated_at || now),
      }))
      .filter((w) => Number.isFinite(w.id) && Number.isFinite(w.subjectId));

    const parsedFiles: BackupFileRow[] = rawFiles
      .map((f) => {
        const rawFilename = String(f.filename ?? '').trim();
        const sanitized = sanitizeFilename(String(f.sanitized_filename || rawFilename || 'file'));
        const ext = String(f.extension || getExtension(sanitized)).toLowerCase();
        const sizeBytes = Number(f.size_bytes ?? 0);
        return {
          id: Number(f.id),
          workId: Number(f.work_id),
          filename: rawFilename || sanitized,
          sanitizedFilename: sanitized,
          extension: ext,
          sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? Math.floor(sizeBytes) : 0,
          storageKey: String(f.storage_key ?? ''),
          gdriveFileId: f.gdrive_file_id ? String(f.gdrive_file_id) : null,
          contentType: resolveMimeType(ext, f.content_type ? String(f.content_type) : undefined),
          createdAt: String(f.created_at || now),
        };
      })
      .filter((f) => Number.isFinite(f.id) && Number.isFinite(f.workId) && f.storageKey.length > 0);

    const rawFreq = metaMap.get('backup_frequency');
    const backupFrequency: BackupFrequency = isBackupFrequency(rawFreq) ? rawFreq : 'manual';
    const totalSizeBytes = parsedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);

    return {
      meta: {
        schemaVersion: BACKUP_SCHEMA_VERSION,
        app: 'labrepo',
        createdAt: metaMap.get('created_at') || now,
        sourceUserId: metaMap.get('source_user_id') || '',
        sourceGdriveEmail: metaMap.get('source_gdrive_email') || null,
        backupFrequency,
        sessionCount: sessions.length,
        subjectCount: parsedSubjects.length,
        workCount: parsedWorks.length,
        fileCount: parsedFiles.length,
        totalSizeBytes,
      },
      sessions,
      subjects: parsedSubjects,
      works: parsedWorks,
      files: parsedFiles,
    };
  } finally {
    sqlite.close();
  }
}

export function parseStorageKeyToHierarchy(key: string): {
  sessionName: string;
  subjectName: string;
  workTitle: string;
  filename: string;
} | null {
  const parts = key.split('/').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;

  if (parts.length >= 5) {
    return {
      sessionName: parts[1],
      subjectName: parts[2],
      workTitle: parts[3],
      filename: parts.slice(4).join('_'),
    };
  }
  if (parts.length === 4) {
    return {
      sessionName: parts[1],
      subjectName: parts[2],
      workTitle: 'Files',
      filename: parts[3],
    };
  }
  if (parts.length === 3) {
    return {
      sessionName: parts[1],
      subjectName: 'Imported',
      workTitle: 'Files',
      filename: parts[2],
    };
  }
  return {
    sessionName: 'Imported',
    subjectName: 'Drive Files',
    workTitle: 'Files',
    filename: parts[1],
  };
}

function makeTempSqlitePath(prefix: string): string {
  fs.mkdirSync(TEMP_BACKUP_DIR, { recursive: true });
  return path.join(TEMP_BACKUP_DIR, `${prefix}-${crypto.randomUUID()}.sqlite`);
}

async function unlinkSafe(filePath: string | null): Promise<void> {
  if (!filePath) return;
  await fs.promises.unlink(filePath).catch(() => {});
}

async function downloadDriveFileToTemp(
  storage: StorageAdapter,
  entry: DriveEntryMetadata,
): Promise<string> {
  if (entry.size > MAX_BACKUP_DOWNLOAD_BYTES) {
    throw Object.assign(
      new Error(`Backup file exceeds maximum allowed size (${Math.round(MAX_BACKUP_DOWNLOAD_BYTES / (1024 * 1024))} MB)`),
      { statusCode: 400 },
    );
  }

  const tempPath = makeTempSqlitePath('restore');
  try {
    if (typeof storage.downloadStream === 'function') {
      const { stream } = await storage.downloadStream(entry.name, { fileId: entry.id });
      const writeStream = fs.createWriteStream(tempPath);
      let written = 0;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          stream.destroy();
          writeStream.destroy();
          reject(err);
        };

        stream.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          written += buf.length;
          if (written > MAX_BACKUP_DOWNLOAD_BYTES) {
            fail(
              Object.assign(
                new Error(`Backup file exceeds maximum allowed size (${Math.round(MAX_BACKUP_DOWNLOAD_BYTES / (1024 * 1024))} MB)`),
                { statusCode: 400 },
              ),
            );
            return;
          }
          if (!writeStream.write(buf)) {
            stream.pause();
            writeStream.once('drain', () => stream.resume());
          }
        });
        stream.on('error', fail);
        writeStream.on('error', fail);
        stream.on('end', () => {
          writeStream.end(() => {
            if (!settled) {
              settled = true;
              resolve();
            }
          });
        });
      });
    } else {
      const { data } = await storage.download(entry.name);
      if (data.length > MAX_BACKUP_DOWNLOAD_BYTES) {
        throw Object.assign(new Error('Backup file exceeds maximum allowed size'), { statusCode: 400 });
      }
      await fs.promises.writeFile(tempPath, data);
    }
    return tempPath;
  } catch (err) {
    await unlinkSafe(tempPath);
    throw err;
  }
}

async function getLocalCounts(db: any, userId: string) {
  const [sessionRow] = await db
    .select({ c: sql<number>`COUNT(*)::int` })
    .from(academicSessions)
    .where(eq(academicSessions.userId, userId));
  const [subjectRow] = await db
    .select({ c: sql<number>`COUNT(*)::int` })
    .from(subjects)
    .where(eq(subjects.userId, userId));
  const [workRow] = await db
    .select({ c: sql<number>`COUNT(*)::int` })
    .from(works)
    .where(eq(works.userId, userId));
  const [fileRow] = await db
    .select({
      c: sql<number>`COUNT(*)::int`,
      totalSize: sql<number>`COALESCE(SUM(${files.sizeBytes}), 0)::bigint`,
    })
    .from(files)
    .where(eq(files.userId, userId));

  return {
    sessions: Number(sessionRow?.c ?? 0),
    subjects: Number(subjectRow?.c ?? 0),
    works: Number(workRow?.c ?? 0),
    files: Number(fileRow?.c ?? 0),
    totalSizeBytes: Number(fileRow?.totalSize ?? 0),
  };
}

function sanitizeBackupErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Backup failed');
  return raw.replace(/\s+/g, ' ').trim().slice(0, 240);
}

export async function getBackupStatusForUser(userId: string) {
  const db = getDb();
  const [user] = await db
    .select({
      gdriveConnectedAt: users.gdriveConnectedAt,
      gdriveEmail: users.gdriveEmail,
      gdriveBackupFrequency: users.gdriveBackupFrequency,
      gdriveLastBackupAt: users.gdriveLastBackupAt,
      gdriveLastBackupStatus: users.gdriveLastBackupStatus,
      gdriveLastBackupError: users.gdriveLastBackupError,
      gdriveLastBackupSizeBytes: users.gdriveLastBackupSizeBytes,
      gdriveNextBackupAt: users.gdriveNextBackupAt,
      gdriveRestorePromptPending: users.gdriveRestorePromptPending,
    })
    .from(users)
    .where(eq(users.authId, userId))
    .limit(1);

  const localCounts = await getLocalCounts(db, userId);
  const driver = process.env.STORAGE_DRIVER || 'mock';

  return {
    supported: driver === 'gdrive',
    connected: Boolean(user?.gdriveConnectedAt),
    gdriveEmail: user?.gdriveEmail ?? null,
    frequency: isBackupFrequency(user?.gdriveBackupFrequency)
      ? user.gdriveBackupFrequency
      : ('manual' as BackupFrequency),
    lastBackupAt: user?.gdriveLastBackupAt ?? null,
    lastBackupStatus: user?.gdriveLastBackupStatus ?? null,
    lastBackupError: user?.gdriveLastBackupError ?? null,
    lastBackupSizeBytes: user?.gdriveLastBackupSizeBytes ?? null,
    nextBackupAt: user?.gdriveNextBackupAt ?? null,
    promptPending: Boolean(user?.gdriveRestorePromptPending),
    localCounts,
  };
}

export async function createAndUploadBackup(
  userId: string,
  meta?: { ipAddress?: string; userAgent?: string },
) {
  const db = getDb();
  const [user] = await db
    .select({
      authId: users.authId,
      gdriveEmail: users.gdriveEmail,
      gdriveBackupFrequency: users.gdriveBackupFrequency,
      gdriveLastBackupFileId: users.gdriveLastBackupFileId,
    })
    .from(users)
    .where(eq(users.authId, userId))
    .limit(1);

  if (!user) {
    throw Object.assign(new Error('User not found'), { statusCode: 404 });
  }

  const adapter = await getGDriveAdapterForUser(userId);
  if (!adapter || !isBackupCapableAdapter(adapter)) {
    throw Object.assign(
      new Error('Google Drive not connected. Please connect your Google Drive first.'),
      { statusCode: 403 },
    );
  }

  const tempPath = makeTempSqlitePath('backup');
  try {
    const userSessions = await db
      .select()
      .from(academicSessions)
      .where(eq(academicSessions.userId, userId));
    const userSubjects = await db
      .select()
      .from(subjects)
      .where(eq(subjects.userId, userId));
    const userWorks = await db
      .select()
      .from(works)
      .where(eq(works.userId, userId));
    const userFiles = await db
      .select()
      .from(files)
      .where(eq(files.userId, userId));

    // Only list Drive once if any pre-migration file rows are missing gdriveFileId.
    let driveIdByName: Map<string, string> | null = null;
    if (userFiles.some((f) => !f.gdriveFileId)) {
      const entries = await adapter.listAllEntriesWithMetadata();
      driveIdByName = new Map();
      for (const e of entries) {
        if (!isBackupFileEntry(e)) {
          driveIdByName.set(e.name, e.id);
        }
      }
    }

    const now = new Date().toISOString();
    const frequency: BackupFrequency = isBackupFrequency(user.gdriveBackupFrequency)
      ? user.gdriveBackupFrequency
      : 'manual';

    const mappedFiles: BackupFileRow[] = userFiles.map((f) => ({
      id: f.id,
      workId: f.workId,
      filename: f.filename,
      sanitizedFilename: f.sanitizedFilename,
      extension: f.extension,
      sizeBytes: f.sizeBytes,
      storageKey: f.storageKey,
      gdriveFileId: f.gdriveFileId ?? driveIdByName?.get(f.storageKey) ?? null,
      contentType: f.contentType,
      createdAt: f.createdAt,
    }));

    const totalSizeBytes = mappedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);

    const payload: BackupPayload = {
      meta: {
        schemaVersion: BACKUP_SCHEMA_VERSION,
        app: 'labrepo',
        createdAt: now,
        sourceUserId: userId,
        sourceGdriveEmail: user.gdriveEmail ?? null,
        backupFrequency: frequency,
        sessionCount: userSessions.length,
        subjectCount: userSubjects.length,
        workCount: userWorks.length,
        fileCount: mappedFiles.length,
        totalSizeBytes,
      },
      sessions: userSessions.map((s) => ({
        id: s.id,
        name: s.name,
        autoDelete: s.autoDelete,
        autoDeleteDate: s.autoDeleteDate ?? null,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      })),
      subjects: userSubjects.map((s) => ({
        id: s.id,
        sessionId: s.sessionId,
        name: s.name,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      })),
      works: userWorks.map((w) => ({
        id: w.id,
        subjectId: w.subjectId,
        title: w.title,
        createdAt: w.createdAt,
        updatedAt: w.updatedAt,
      })),
      files: mappedFiles,
    };

    writeBackupSqliteFile(tempPath, payload);
    const uploaded = await adapter.uploadBackupFile(tempPath, user.gdriveLastBackupFileId);
    const nextBackupAt = computeNextBackupAt(frequency, now);

    await db
      .update(users)
      .set({
        gdriveLastBackupAt: now,
        gdriveLastBackupStatus: 'ok',
        gdriveLastBackupError: null,
        gdriveLastBackupFileId: uploaded.fileId,
        gdriveLastBackupSizeBytes: uploaded.sizeBytes,
        gdriveNextBackupAt: nextBackupAt,
        updatedAt: now,
      })
      .where(eq(users.authId, userId));

    await writeAuditLog({
      userId,
      action: 'gdrive_backup_created',
      resourceType: 'storage',
      resourceId: uploaded.fileId,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
      metadata: {
        sizeBytes: uploaded.sizeBytes,
        sessionCount: payload.meta.sessionCount,
        subjectCount: payload.meta.subjectCount,
        workCount: payload.meta.workCount,
        fileCount: payload.meta.fileCount,
      },
    });

    return {
      fileId: uploaded.fileId,
      sizeBytes: uploaded.sizeBytes,
      createdAt: now,
      nextBackupAt,
      counts: {
        sessions: payload.meta.sessionCount,
        subjects: payload.meta.subjectCount,
        works: payload.meta.workCount,
        files: payload.meta.fileCount,
      },
    };
  } catch (err) {
    const errMsg = sanitizeBackupErrorMessage(err);
    await db
      .update(users)
      .set({
        gdriveLastBackupStatus: 'error',
        gdriveLastBackupError: errMsg,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.authId, userId))
      .catch(() => {});
    throw err;
  } finally {
    await unlinkSafe(tempPath);
  }
}

export async function inspectDriveForRestore(userId: string) {
  const db = getDb();
  const adapter = await getGDriveAdapterForUser(userId);
  if (!adapter || !isBackupCapableAdapter(adapter)) {
    throw Object.assign(
      new Error('Google Drive not connected. Please connect your Google Drive first.'),
      { statusCode: 403 },
    );
  }

  const localCounts = await getLocalCounts(db, userId);
  const hasLocalData =
    localCounts.sessions > 0 ||
    localCounts.subjects > 0 ||
    localCounts.works > 0 ||
    localCounts.files > 0;

  const entries = await adapter.listAllEntriesWithMetadata();
  const backupEntries = entries
    .filter(isBackupFileEntry)
    .sort((a, b) => (b.modifiedTime || '').localeCompare(a.modifiedTime || ''));
  const backupEntry = backupEntries[0] ?? null;
  const driveFiles = entries.filter((e) => !isBackupFileEntry(e));

  if (!backupEntry && driveFiles.length === 0) {
    await db
      .update(users)
      .set({ gdriveRestorePromptPending: 0 })
      .where(eq(users.authId, userId));

    return {
      state: 'empty' as const,
      hasLocalData,
      localCounts,
      driveFileCount: 0,
      backup: null,
    };
  }

  if (!backupEntry) {
    return {
      state: 'data_only' as const,
      hasLocalData,
      localCounts,
      driveFileCount: driveFiles.length,
      backup: null,
    };
  }

  let tempPath: string | null = null;
  try {
    tempPath = await downloadDriveFileToTemp(adapter, backupEntry);
    const payload = readAndValidateBackupSqliteFile(tempPath);

    const driveIds = new Set(driveFiles.map((e) => e.id));
    const driveNames = new Set(driveFiles.map((e) => e.name));
    const matchedDriveIds = new Set<string>();
    const matchedDriveNames = new Set<string>();
    let missingInDriveCount = 0;

    for (const f of payload.files) {
      if (f.gdriveFileId && driveIds.has(f.gdriveFileId)) {
        matchedDriveIds.add(f.gdriveFileId);
        continue;
      }
      if (driveNames.has(f.storageKey)) {
        matchedDriveNames.add(f.storageKey);
        continue;
      }
      missingInDriveCount += 1;
    }

    const unmappedInDriveCount = driveFiles.filter(
      (e) => !matchedDriveIds.has(e.id) && !matchedDriveNames.has(e.name),
    ).length;

    return {
      state: 'backup_and_data' as const,
      hasLocalData,
      localCounts,
      driveFileCount: driveFiles.length,
      backup: {
        fileId: backupEntry.id,
        fileSizeBytes: backupEntry.size,
        createdAt: payload.meta.createdAt,
        sourceGdriveEmail: payload.meta.sourceGdriveEmail,
        schemaVersion: payload.meta.schemaVersion,
        suggestedFrequency: payload.meta.backupFrequency,
        counts: {
          sessions: payload.meta.sessionCount,
          subjects: payload.meta.subjectCount,
          works: payload.meta.workCount,
          files: payload.meta.fileCount,
          totalSizeBytes: payload.meta.totalSizeBytes,
        },
        missingInDriveCount,
        unmappedInDriveCount,
      },
    };
  } finally {
    await unlinkSafe(tempPath);
  }
}

export async function restoreFromBackup(
  userId: string,
  options: { importUnmapped?: boolean; ipAddress?: string; userAgent?: string } = {},
) {
  const db = getDb();
  const adapter = await getGDriveAdapterForUser(userId);
  if (!adapter || !isBackupCapableAdapter(adapter)) {
    throw Object.assign(
      new Error('Google Drive not connected. Please connect your Google Drive first.'),
      { statusCode: 403 },
    );
  }

  const entries = await adapter.listAllEntriesWithMetadata();
  const backupEntries = entries
    .filter(isBackupFileEntry)
    .sort((a, b) => (b.modifiedTime || '').localeCompare(a.modifiedTime || ''));
  const backupEntry = backupEntries[0] ?? null;
  const driveFiles = entries.filter((e) => !isBackupFileEntry(e));

  if (!backupEntry && driveFiles.length === 0) {
    throw Object.assign(
      new Error('No LabRepo backup or files found in Google Drive.'),
      { statusCode: 404 },
    );
  }

  const driveById = new Map(driveFiles.map((e) => [e.id, e]));
  const driveByName = new Map(driveFiles.map((e) => [e.name, e]));

  let payload: BackupPayload | null = null;
  let tempPath: string | null = null;

  try {
    if (backupEntry) {
      tempPath = await downloadDriveFileToTemp(adapter, backupEntry);
      payload = readAndValidateBackupSqliteFile(tempPath);
    }

    const summary = await db.transaction(async (tx: any) => {
      let importedSessions = 0;
      let importedSubjects = 0;
      let importedWorks = 0;
      let importedFiles = 0;
      let skippedDuplicates = 0;
      let skippedMissing = 0;
      let importedUnmapped = 0;

      const sessionCache = new Map<string, number>();
      const subjectCache = new Map<string, number>();
      const workCache = new Map<string, number>();

      const getOrCreateSession = async (
        name: string,
        meta?: { autoDelete?: number; autoDeleteDate?: string | null; createdAt?: string; updatedAt?: string },
      ): Promise<number> => {
        const cached = sessionCache.get(name);
        if (cached) return cached;

        const [existing] = await tx
          .select({ id: academicSessions.id })
          .from(academicSessions)
          .where(and(eq(academicSessions.userId, userId), eq(academicSessions.name, name)))
          .limit(1);
        if (existing) {
          sessionCache.set(name, existing.id);
          return existing.id;
        }

        const now = new Date().toISOString();
        const [inserted] = await tx
          .insert(academicSessions)
          .values({
            userId,
            name,
            autoDelete: meta?.autoDelete ?? 0,
            autoDeleteDate: meta?.autoDeleteDate ?? null,
            createdAt: meta?.createdAt ?? now,
            updatedAt: meta?.updatedAt ?? now,
          })
          .returning({ id: academicSessions.id });
        sessionCache.set(name, inserted.id);
        importedSessions += 1;
        return inserted.id;
      };

      const getOrCreateSubject = async (
        sessionId: number,
        name: string,
        meta?: { createdAt?: string; updatedAt?: string },
      ): Promise<number> => {
        const key = `${sessionId}::${name}`;
        const cached = subjectCache.get(key);
        if (cached) return cached;

        const [existing] = await tx
          .select({ id: subjects.id })
          .from(subjects)
          .where(and(eq(subjects.sessionId, sessionId), eq(subjects.name, name)))
          .limit(1);
        if (existing) {
          subjectCache.set(key, existing.id);
          return existing.id;
        }

        const now = new Date().toISOString();
        const [inserted] = await tx
          .insert(subjects)
          .values({
            sessionId,
            userId,
            name,
            createdAt: meta?.createdAt ?? now,
            updatedAt: meta?.updatedAt ?? now,
          })
          .returning({ id: subjects.id });
        subjectCache.set(key, inserted.id);
        importedSubjects += 1;
        return inserted.id;
      };

      const getOrCreateWork = async (
        subjectId: number,
        title: string,
        meta?: { createdAt?: string; updatedAt?: string },
      ): Promise<number> => {
        const key = `${subjectId}::${title}`;
        const cached = workCache.get(key);
        if (cached) return cached;

        const [existing] = await tx
          .select({ id: works.id })
          .from(works)
          .where(and(eq(works.subjectId, subjectId), eq(works.title, title)))
          .limit(1);
        if (existing) {
          workCache.set(key, existing.id);
          return existing.id;
        }

        const now = new Date().toISOString();
        const [inserted] = await tx
          .insert(works)
          .values({
            subjectId,
            userId,
            title,
            createdAt: meta?.createdAt ?? now,
            updatedAt: meta?.updatedAt ?? now,
          })
          .returning({ id: works.id });
        workCache.set(key, inserted.id);
        importedWorks += 1;
        return inserted.id;
      };

      const insertFileIfMissing = async (params: {
        workId: number;
        filename: string;
        sanitizedFilename: string;
        extension: string;
        sizeBytes: number;
        storageKey: string;
        gdriveFileId: string;
        contentType: string;
        createdAt: string;
      }): Promise<'inserted' | 'duplicate'> => {
        const [existingByKey] = await tx
          .select({ id: files.id })
          .from(files)
          .where(and(eq(files.workId, params.workId), eq(files.storageKey, params.storageKey)))
          .limit(1);
        if (existingByKey) return 'duplicate';

        const [existingByDriveId] = await tx
          .select({ id: files.id })
          .from(files)
          .where(and(eq(files.userId, userId), eq(files.gdriveFileId, params.gdriveFileId)))
          .limit(1);
        if (existingByDriveId) return 'duplicate';

        await tx.insert(files).values({
          workId: params.workId,
          userId,
          filename: params.filename,
          sanitizedFilename: params.sanitizedFilename,
          extension: params.extension,
          sizeBytes: params.sizeBytes,
          storageKey: params.storageKey,
          gdriveFileId: params.gdriveFileId,
          contentType: params.contentType,
          createdAt: params.createdAt,
        });
        return 'inserted';
      };

      const matchedDriveIds = new Set<string>();

      if (payload) {
        const oldSessionToNew = new Map<number, number>();
        const oldSubjectToNew = new Map<number, number>();
        const oldWorkToNew = new Map<number, number>();

        for (const s of payload.sessions) {
          const newId = await getOrCreateSession(s.name, s);
          oldSessionToNew.set(s.id, newId);
        }
        for (const sub of payload.subjects) {
          const newSessionId = oldSessionToNew.get(sub.sessionId);
          if (!newSessionId) continue;
          const newId = await getOrCreateSubject(newSessionId, sub.name, sub);
          oldSubjectToNew.set(sub.id, newId);
        }
        for (const w of payload.works) {
          const newSubjectId = oldSubjectToNew.get(w.subjectId);
          if (!newSubjectId) continue;
          const newId = await getOrCreateWork(newSubjectId, w.title, w);
          oldWorkToNew.set(w.id, newId);
        }

        for (const f of payload.files) {
          const newWorkId = oldWorkToNew.get(f.workId);
          if (!newWorkId) continue;

          const matched =
            (f.gdriveFileId ? driveById.get(f.gdriveFileId) : undefined) ??
            driveByName.get(f.storageKey);

          if (!matched) {
            skippedMissing += 1;
            continue;
          }

          matchedDriveIds.add(matched.id);
          const result = await insertFileIfMissing({
            workId: newWorkId,
            filename: f.filename,
            sanitizedFilename: f.sanitizedFilename,
            extension: f.extension,
            sizeBytes: matched.size > 0 ? matched.size : f.sizeBytes,
            storageKey: matched.name,
            gdriveFileId: matched.id,
            contentType: f.contentType || matched.mimeType,
            createdAt: f.createdAt,
          });
          if (result === 'inserted') importedFiles += 1;
          else skippedDuplicates += 1;
        }
      }

      const shouldImportUnmapped = !payload || Boolean(options.importUnmapped);
      if (shouldImportUnmapped) {
        const now = new Date().toISOString();
        for (const entry of driveFiles) {
          if (matchedDriveIds.has(entry.id)) continue;
          const parsed = parseStorageKeyToHierarchy(entry.name);
          if (!parsed) continue;

          const sessionId = await getOrCreateSession(parsed.sessionName);
          const subjectId = await getOrCreateSubject(sessionId, parsed.subjectName);
          const workId = await getOrCreateWork(subjectId, parsed.workTitle);

          const sanitized = sanitizeFilename(parsed.filename);
          const ext = getExtension(sanitized);
          const result = await insertFileIfMissing({
            workId,
            filename: parsed.filename,
            sanitizedFilename: sanitized,
            extension: ext,
            sizeBytes: entry.size,
            storageKey: entry.name,
            gdriveFileId: entry.id,
            contentType: resolveMimeType(ext, entry.mimeType),
            createdAt: entry.modifiedTime || now,
          });
          if (result === 'inserted') {
            importedFiles += 1;
            importedUnmapped += 1;
          } else {
            skippedDuplicates += 1;
          }
        }
      }

      // Recompute user_usage_stats from authoritative files rows
      const [fileStats] = await tx
        .select({
          totalSize: sql<number>`COALESCE(SUM(${files.sizeBytes}), 0)::bigint`,
          count: sql<number>`COUNT(${files.id})::int`,
        })
        .from(files)
        .where(eq(files.userId, userId));

      await tx
        .insert(userUsageStats)
        .values({
          userId,
          storageUsed: Number(fileStats?.totalSize ?? 0),
          fileCount: Number(fileStats?.count ?? 0),
        })
        .onConflictDoUpdate({
          target: userUsageStats.userId,
          set: {
            storageUsed: Number(fileStats?.totalSize ?? 0),
            fileCount: Number(fileStats?.count ?? 0),
          },
        });

      await tx
        .update(users)
        .set({
          gdriveRestorePromptPending: 0,
          ...(backupEntry
            ? {
                gdriveLastBackupFileId: backupEntry.id,
                gdriveLastBackupSizeBytes: backupEntry.size,
              }
            : {}),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(users.authId, userId));

      return {
        source: payload ? ('backup_sqlite' as const) : ('drive_paths' as const),
        importedSessions,
        importedSubjects,
        importedWorks,
        importedFiles,
        skippedDuplicates,
        skippedMissing,
        importedUnmapped,
      };
    });

    await writeAuditLog({
      userId,
      action: 'gdrive_backup_restored',
      resourceType: 'storage',
      resourceId: backupEntry?.id ?? undefined,
      ipAddress: options.ipAddress,
      userAgent: options.userAgent,
      metadata: summary,
    });

    return summary;
  } finally {
    await unlinkSafe(tempPath);
  }
}

async function getLatestUserDataTimestamp(db: any, userId: string): Promise<string | null> {
  const queries = await Promise.all([
    db
      .select({ ts: sql<string | null>`MAX(${academicSessions.updatedAt})` })
      .from(academicSessions)
      .where(eq(academicSessions.userId, userId)),
    db
      .select({ ts: sql<string | null>`MAX(${subjects.updatedAt})` })
      .from(subjects)
      .where(eq(subjects.userId, userId)),
    db
      .select({ ts: sql<string | null>`MAX(${works.updatedAt})` })
      .from(works)
      .where(eq(works.userId, userId)),
    db
      .select({ ts: sql<string | null>`MAX(${files.createdAt})` })
      .from(files)
      .where(eq(files.userId, userId)),
  ]);

  let latest: string | null = null;
  for (const [row] of queries) {
    const ts = row?.ts;
    if (ts && (!latest || ts > latest)) {
      latest = ts;
    }
  }
  return latest;
}

export async function runScheduledBackups(): Promise<void> {
  if ((process.env.STORAGE_DRIVER || 'mock') !== 'gdrive') return;

  const db = getDb();
  const now = new Date().toISOString();

  const dueUsers = await db
    .select({
      authId: users.authId,
      gdriveBackupFrequency: users.gdriveBackupFrequency,
      gdriveLastBackupAt: users.gdriveLastBackupAt,
      gdriveLastBackupFileId: users.gdriveLastBackupFileId,
    })
    .from(users)
    .where(
      and(
        isNotNull(users.gdriveRefreshToken),
        ne(users.gdriveBackupFrequency, 'manual'),
        isNotNull(users.gdriveNextBackupAt),
        lte(users.gdriveNextBackupAt, now),
      ),
    )
    .limit(25);

  for (const user of dueUsers) {
    const frequency: BackupFrequency = isBackupFrequency(user.gdriveBackupFrequency)
      ? user.gdriveBackupFrequency
      : 'manual';
    if (frequency === 'manual') continue;

    try {
      const latestDataAt = await getLatestUserDataTimestamp(db, user.authId);
      const alreadyCurrent =
        Boolean(user.gdriveLastBackupAt) &&
        Boolean(user.gdriveLastBackupFileId) &&
        (!latestDataAt || latestDataAt <= user.gdriveLastBackupAt!);

      if (alreadyCurrent) {
        await db
          .update(users)
          .set({ gdriveNextBackupAt: computeNextBackupAt(frequency, now) })
          .where(eq(users.authId, user.authId));
        continue;
      }

      await createAndUploadBackup(user.authId);
      console.log(`[backup] Completed scheduled ${frequency} backup for user ${user.authId}`);
    } catch (err) {
      console.error(`[backup] Scheduled backup failed for user ${user.authId}:`, err);
      // Push next run forward to avoid hammering Drive every hour after a transient failure
      await db
        .update(users)
        .set({ gdriveNextBackupAt: computeNextBackupAt('daily', now) })
        .where(eq(users.authId, user.authId))
        .catch(() => {});
    }
  }
}
