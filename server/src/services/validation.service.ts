export interface ValidationResult {
  valid: boolean;
  sanitizedFilename?: string;
  extension?: string;
  contentType?: string;
  reason?: string;
}

export interface ValidationInput {
  filename: string;
  size: number;
  contentType?: string;
  allowedExtensions: Set<string>;
  maxBytes: number;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  py: 'text/x-python',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  jsx: 'text/jsx',
  ts: 'text/typescript',
  tsx: 'text/tsx',
  c: 'text/x-c',
  h: 'text/x-c',
  hpp: 'text/x-c++src',
  cpp: 'text/x-c++src',
  java: 'text/x-java',
  kt: 'text/x-kotlin',
  cs: 'text/x-csharp',
  go: 'text/x-go',
  rs: 'text/x-rust',
  swift: 'text/x-swift',
  php: 'text/x-php',
  rb: 'text/x-ruby',
  r: 'text/x-r',
  scala: 'text/x-scala',
  sql: 'text/x-sql',
  html: 'text/html',
  css: 'text/css',
  scss: 'text/x-scss',
  json: 'application/json',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  xml: 'application/xml',
  md: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  ipynb: 'application/x-ipynb+json',
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogg: 'video/ogg',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  flac: 'audio/flac',
  opus: 'audio/opus',
  env: 'text/plain',
  sh: 'application/x-sh',
  bat: 'application/x-msdownload',
  ps1: 'text/plain',
  toml: 'text/plain',
  ini: 'text/plain',
  cfg: 'text/plain',
  conf: 'text/plain',
  log: 'text/plain',
  dockerfile: 'text/plain',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  rtf: 'application/rtf',
  tex: 'application/x-tex',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
};

export function getContentType(ext: string): string {
  return MIME_BY_EXTENSION[ext.toLowerCase()] || 'application/octet-stream';
}

export function resolveMimeType(ext: string, clientContentType?: string): string {
  const normalized = clientContentType?.split(';')[0].trim().toLowerCase();
  if (normalized && normalized !== 'application/octet-stream') {
    return normalized;
  }
  return getContentType(ext);
}

export function sanitizeFilename(filename: string): string {
  const baseName = filename
    .replace(/[\\/]+/g, '/')
    .split('/')
    .filter(Boolean)
    .pop() ?? filename;

  const normalized = baseName
    .replace(/[<>:"|?*\x00-\x1F]/g, '_')
    .replace(/\.{2,}/g, '.')
    .trim()
    .replace(/^\.+/, '_');

  return normalized || 'file';
}

export function getExtension(filename: string): string {
  const parts = filename.split('.');
  if (parts.length < 2) {
    return '';
  }
  return parts[parts.length - 1].toLowerCase();
}

export function validateUploadCandidate(input: ValidationInput): ValidationResult {
  const { filename, size, contentType, allowedExtensions, maxBytes } = input;

  if (!filename || filename.trim().length === 0) {
    return { valid: false, reason: 'Filename is required.' };
  }

  if (filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return { valid: false, reason: 'Path traversal is not allowed in filenames.' };
  }

  const sanitizedFilename = sanitizeFilename(filename);
  const extension = getExtension(sanitizedFilename);

  if (!allowedExtensions.has(extension)) {
    return {
      valid: false,
      sanitizedFilename,
      extension,
      reason: `Unsupported file extension: .${extension || 'unknown'}`,
    };
  }

  if (!Number.isFinite(size) || size < 0) {
    return {
      valid: false,
      sanitizedFilename,
      extension,
      reason: 'File size must be a non-negative number.',
    };
  }

  if (size > maxBytes) {
    return {
      valid: false,
      sanitizedFilename,
      extension,
      reason: `File is larger than the allowed size of ${maxBytes} bytes.`,
    };
  }

  const normalizedContentType = resolveMimeType(extension, contentType);

  return {
    valid: true,
    sanitizedFilename,
    extension,
    contentType: normalizedContentType,
  };
}
