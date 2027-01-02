export type CodeRuntimeKind =
  | 'js'
  | 'ts'
  | 'html'
  | 'css'
  | 'python'
  | 'sql'
  | 'json'
  | 'markdown'
  | 'remote'
  | 'none';

export interface CodeRuntimeSpec {
  runtime: CodeRuntimeKind;
  sandboxKind: 'browser' | 'piston' | 'preview' | 'none';
  label: string;
  remoteLanguage?: string;
  timeoutMs?: number;
  supportsStdin?: boolean;
  editable: boolean;
}

export const MAX_EDITABLE_BYTES = 1024 * 1024; // 1 MB

const SPECS: Record<string, CodeRuntimeSpec> = {
  js: { runtime: 'js', sandboxKind: 'browser', label: 'JavaScript', timeoutMs: 5000, editable: true },
  mjs: { runtime: 'js', sandboxKind: 'browser', label: 'JavaScript (ESM)', timeoutMs: 5000, editable: true },
  cjs: { runtime: 'js', sandboxKind: 'browser', label: 'JavaScript (CJS)', timeoutMs: 5000, editable: true },
  ts: { runtime: 'ts', sandboxKind: 'browser', label: 'TypeScript', timeoutMs: 5000, editable: true },
  html: { runtime: 'html', sandboxKind: 'preview', label: 'HTML Live', timeoutMs: 5000, editable: true },
  css: { runtime: 'css', sandboxKind: 'preview', label: 'CSS Live', timeoutMs: 5000, editable: true },
  scss: { runtime: 'none', sandboxKind: 'none', label: 'SCSS', editable: true },
  json: { runtime: 'json', sandboxKind: 'preview', label: 'JSON', editable: true },
  md: { runtime: 'markdown', sandboxKind: 'preview', label: 'Markdown', editable: true },
  py: { runtime: 'python', sandboxKind: 'browser', label: 'Python (Pyodide)', timeoutMs: 12000, supportsStdin: true, editable: true },
  sql: { runtime: 'sql', sandboxKind: 'browser', label: 'SQL (SQLite)', timeoutMs: 5000, editable: true },

  // Compiled & server languages executed via isolated Piston Docker container
  c: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'c', label: 'C', supportsStdin: true, editable: true },
  h: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'c', label: 'C Header', supportsStdin: true, editable: true },
  cpp: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'cpp', label: 'C++', supportsStdin: true, editable: true },
  hpp: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'cpp', label: 'C++ Header', supportsStdin: true, editable: true },
  java: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'java', label: 'Java', supportsStdin: true, editable: true },
  kt: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'kotlin', label: 'Kotlin', supportsStdin: true, editable: true },
  cs: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'csharp', label: 'C#', supportsStdin: true, editable: true },
  go: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'go', label: 'Go', supportsStdin: true, editable: true },
  rs: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'rust', label: 'Rust', supportsStdin: true, editable: true },
  php: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'php', label: 'PHP', supportsStdin: true, editable: true },
  rb: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'ruby', label: 'Ruby', supportsStdin: true, editable: true },
  r: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'r', label: 'R', supportsStdin: true, editable: true },
  scala: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'scala', label: 'Scala', supportsStdin: true, editable: true },
  swift: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'swift', label: 'Swift', supportsStdin: true, editable: true },
  sh: { runtime: 'remote', sandboxKind: 'piston', remoteLanguage: 'bash', label: 'Shell', supportsStdin: true, editable: true },
};

export function getCodeRuntimeSpec(ext: string): CodeRuntimeSpec {
  const key = ext.toLowerCase().replace(/^\./, '');
  return (
    SPECS[key] ?? {
      runtime: 'none',
      sandboxKind: 'none',
      label: key ? key.toUpperCase() : 'TEXT',
      editable: true,
    }
  );
}
