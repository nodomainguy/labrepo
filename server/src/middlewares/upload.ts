import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import multer from 'multer';
import { getSecurityConfig } from '../services/config.service.js';

const securityConfig = getSecurityConfig();

const TEMP_UPLOAD_DIR = path.join(os.tmpdir(), 'labrepo-uploads');
if (!fs.existsSync(TEMP_UPLOAD_DIR)) {
  fs.mkdirSync(TEMP_UPLOAD_DIR, { recursive: true });
}

// Disk storage ensures legacy/fallback multipart uploads never buffer large files in RAM.
const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(TEMP_UPLOAD_DIR, { recursive: true }, (err) => cb(err, TEMP_UPLOAD_DIR));
  },
  filename: (_req, _file, cb) => {
    cb(null, `${crypto.randomUUID()}.upload`);
  },
});

export const upload = multer({
  storage: diskStorage,
  limits: {
    fileSize: securityConfig.maxUploadBytes,
    files: 20,
  },
});

// Dedicated small in-memory uploader for server-owned SEO OG images processed with sharp.
export const ogImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
});

const ALLOWED_AVATAR_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

// Dedicated small in-memory uploader for user profile pictures processed with sharp.
export const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_AVATAR_MIME_TYPES.has(file.mimetype)) {
      const err: any = new Error('Unsupported image format. Please upload a JPEG, PNG, WebP, GIF, or AVIF image.');
      err.statusCode = 400;
      cb(err);
      return;
    }
    cb(null, true);
  },
});

export function cleanupTempFiles(files: Array<{ path?: string } | undefined>): void {
  for (const file of files) {
    if (!file?.path) continue;
    fs.promises.unlink(file.path).catch(() => {
      // Ignore ENOENT / cleanup race
    });
  }
}
