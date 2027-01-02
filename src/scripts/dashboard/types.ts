export interface SessionItem {
  id: number;
  name: string;
  autoDelete?: boolean;
  autoDeleteDate?: string | null;
  subject_count?: number;
  file_count?: number;
  createdAt?: string;
}

export interface SubjectItem {
  id: number;
  sessionId?: number;
  session_id?: number;
  name: string;
  work_count?: number;
  file_count?: number;
  total_size?: number;
}

export interface WorkItem {
  id: number;
  subjectId?: number;
  title: string;
  file_count?: number;
  total_size?: number;
  createdAt: string;
  updatedAt?: string;
}

export interface FileItem {
  id: number;
  workId?: number;
  work_id?: number;
  filename: string;
  extension: string;
  sizeBytes?: number;
  size_bytes?: number;
  createdAt?: string;
  created_at?: string;
  work_title?: string;
  subject_id?: number;
  subject_name?: string;
  session_id?: number;
  session_name?: string;
}

export interface RecycleBinItem {
  id: number;
  item_type: 'session' | 'subject' | 'work' | 'file' | string;
  item_id: number;
  name: string;
  deleted_at: string;
  remaining_days: number;
}

export interface FriendItem {
  id: number;
  friendId: string;
  username: string;
  avatar: string;
  bio: string;
  isAdmin?: boolean;
  status: 'accepted' | 'pending';
  isOutgoing?: boolean;
}

export interface CirclesMessageRecord {
  id?: number;
  friendId: string;
  friendName: string;
  senderId: string;
  receiverId: string;
  text: string;
  sharedFileId?: number;
  filename?: string;
  createdAt: string;
  isSent: boolean;
  isRead?: boolean;
  maxViews?: number;
  viewCount?: number;
}

export interface StorageBreakdownItem {
  ext: string;
  size: number;
  count?: number;
}

export interface StorageStats {
  used: number;
  breakdown: StorageBreakdownItem[];
}

export const TEXT_EXTS = new Set([
  'ipynb', 'py', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'c', 'cpp', 'h', 'hpp',
  'java', 'kt', 'cs', 'go', 'rs', 'swift', 'php', 'rb', 'r', 'scala', 'sql',
  'html', 'css', 'scss', 'json', 'yaml', 'yml', 'xml', 'md', 'txt', 'env',
  'sh', 'bat', 'ps1', 'toml', 'ini', 'cfg', 'conf', 'log', 'dockerfile', 'tex', 'rtf',
]);

export const RUNNABLE_EXTS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'html', 'css', 'py', 'sql', 'json', 'md',
  'c', 'h', 'cpp', 'hpp', 'java', 'kt', 'cs', 'go', 'rs', 'php', 'rb', 'r', 'scala', 'swift', 'sh',
]);

export function isRunnableExt(ext: string): boolean {
  return RUNNABLE_EXTS.has(ext.toLowerCase().replace(/^\./, ''));
}

export const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'svg', 'gif', 'ico']);
export const DOC_EXTS = new Set(['pdf', 'docx', 'xlsx', 'xls', 'csv']);
export const VIDEO_EXTS = new Set(['mp4', 'webm', 'ogg', 'mov', 'mp3', 'm4a', 'aac', 'wav', 'flac', 'opus']);

export const LANG_MAP: Record<string, string> = {
  py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', c: 'c', h: 'c', hpp: 'cpp', cpp: 'cpp',
  java: 'java', kt: 'kotlin', cs: 'csharp', go: 'go', rs: 'rust', swift: 'swift',
  php: 'php', rb: 'ruby', r: 'r', scala: 'scala', sql: 'sql', html: 'html',
  css: 'css', scss: 'scss', json: 'json', yaml: 'yaml', yml: 'yaml', xml: 'xml',
  md: 'markdown', txt: 'plaintext', csv: 'plaintext', env: 'plaintext', sh: 'bash',
  bat: 'batch', ps1: 'powershell', toml: 'toml', ini: 'ini', cfg: 'ini', conf: 'ini',
  log: 'plaintext', dockerfile: 'dockerfile', tex: 'latex', rtf: 'plaintext',
};

export const EXT_COLORS: Record<string, string> = {
  js: '#eab308', mjs: '#eab308', cjs: '#eab308', jsx: '#eab308',
  ts: '#2563eb', tsx: '#2563eb',
  py: '#3572A5', ipynb: '#ea580c',
  c: '#52525b', h: '#52525b', cpp: '#db2777', hpp: '#db2777',
  java: '#b45309', kt: '#7c3aed',
  cs: '#15803d', go: '#0891b2', rs: '#c2410c',
  swift: '#ea580c', php: '#4f46e5', rb: '#991b1b',
  r: '#1d4ed8', scala: '#dc2626', sql: '#d97706',
  html: '#dc2626', css: '#6d28d9', scss: '#be185d',
  json: '#3f3f46', yaml: '#dc2626', yml: '#dc2626', xml: '#0284c7',
  md: '#1e40af', txt: '#71717a', csv: '#15803d',
  env: '#71717a', sh: '#16a34a', bat: '#65a30d', ps1: '#1e3a8a',
  toml: '#9a3412', ini: '#71717a', cfg: '#71717a', conf: '#71717a', log: '#71717a',
  dockerfile: '#0f766e',
  pdf: '#dc2626',
  doc: '#2563eb', docx: '#2563eb',
  xls: '#16a34a', xlsx: '#16a34a',
  ppt: '#ea580c', pptx: '#ea580c',
  rtf: '#71717a', tex: '#15803d',
  png: '#9333ea', jpg: '#9333ea', jpeg: '#9333ea', gif: '#9333ea', svg: '#f59e0b', webp: '#9333ea',
};

export function escapeHtml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getExt(filename: string, fallback = ''): string {
  if (fallback) return fallback.toLowerCase().replace(/^\./, '');
  const parts = filename.split('.');
  return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
}

export function isPreviewableExt(ext: string): boolean {
  const e = ext.toLowerCase();
  return TEXT_EXTS.has(e) || IMAGE_EXTS.has(e) || DOC_EXTS.has(e) || VIDEO_EXTS.has(e);
}

export function getFileIconClass(ext: string): string {
  const e = ext.toLowerCase();
  if (IMAGE_EXTS.has(e)) return 'bi-file-earmark-image';
  if (VIDEO_EXTS.has(e)) return 'bi-file-earmark-play';
  if (e === 'pdf') return 'bi-file-earmark-pdf';
  if (e === 'xlsx' || e === 'xls' || e === 'csv') return 'bi-file-earmark-spreadsheet';
  if (e === 'doc' || e === 'docx' || e === 'rtf' || e === 'tex') return 'bi-file-earmark-richtext';
  if (e === 'ipynb') return 'bi-journal-code';
  if (TEXT_EXTS.has(e)) return 'bi-file-earmark-code';
  if (e === 'zip' || e === 'tar' || e === 'gz') return 'bi-file-earmark-zip';
  return 'bi-file-earmark';
}

export function formatIsoDateHeader(dateStr: string): string {
  if (!dateStr) return 'Undated';
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return dateStr.trim();
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return d.toISOString().split('T')[0];
}
