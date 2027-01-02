import { Router } from 'express';
import { rateLimiter } from '../services/rate-limit.service.js';
import { sanitizeFilename } from '../services/validation.service.js';

export const MAX_REMOTE_CODE_BYTES = 256 * 1024;
export const MAX_REMOTE_STDIN_BYTES = 64 * 1024;
export const MAX_REMOTE_OUTPUT_CHARS = 256 * 1024;
const RUNTIMES_CACHE_TTL_MS = 60 * 1000;

export const ALLOWED_REMOTE_LANGUAGES: Record<
  string,
  { pistonLanguage: string; defaultFilename: string }
> = {
  c: { pistonLanguage: 'c', defaultFilename: 'main.c' },
  h: { pistonLanguage: 'c', defaultFilename: 'main.c' },
  cpp: { pistonLanguage: 'c++', defaultFilename: 'main.cpp' },
  hpp: { pistonLanguage: 'c++', defaultFilename: 'main.cpp' },
  java: { pistonLanguage: 'java', defaultFilename: 'Main.java' },
  kt: { pistonLanguage: 'kotlin', defaultFilename: 'Main.kt' },
  kotlin: { pistonLanguage: 'kotlin', defaultFilename: 'Main.kt' },
  cs: { pistonLanguage: 'csharp', defaultFilename: 'Program.cs' },
  csharp: { pistonLanguage: 'csharp', defaultFilename: 'Program.cs' },
  go: { pistonLanguage: 'go', defaultFilename: 'main.go' },
  rs: { pistonLanguage: 'rust', defaultFilename: 'main.rs' },
  rust: { pistonLanguage: 'rust', defaultFilename: 'main.rs' },
  php: { pistonLanguage: 'php', defaultFilename: 'main.php' },
  rb: { pistonLanguage: 'ruby', defaultFilename: 'main.rb' },
  ruby: { pistonLanguage: 'ruby', defaultFilename: 'main.rb' },
  r: { pistonLanguage: 'rscript', defaultFilename: 'main.r' },
  scala: { pistonLanguage: 'scala', defaultFilename: 'Main.scala' },
  swift: { pistonLanguage: 'swift', defaultFilename: 'main.swift' },
  sh: { pistonLanguage: 'bash', defaultFilename: 'main.sh' },
  bash: { pistonLanguage: 'bash', defaultFilename: 'main.sh' },
};

export interface PistonRuntime {
  language: string;
  version: string;
  aliases?: string[];
}

export function truncateOutput(value: unknown, maxChars = MAX_REMOTE_OUTPUT_CHARS): string {
  const str = typeof value === 'string' ? value : '';
  if (str.length <= maxChars) return str;
  return `${str.slice(0, maxChars)}\n...[output truncated at ${Math.round(maxChars / 1024)} KB]`;
}

export function resolveRemoteLanguage(raw: string): { pistonLanguage: string; defaultFilename: string } | null {
  const normalized = raw.trim().toLowerCase();
  return ALLOWED_REMOTE_LANGUAGES[normalized] ?? null;
}

export function findMatchingRuntime(
  runtimes: PistonRuntime[],
  targetLanguage: string,
): PistonRuntime | null {
  const target = targetLanguage.toLowerCase();
  const exact = runtimes.find((r) => r.language.toLowerCase() === target);
  if (exact) return exact;
  return (
    runtimes.find((r) =>
      Array.isArray(r.aliases) && r.aliases.some((a) => a.toLowerCase() === target),
    ) ?? null
  );
}

export function normalizeSafeFilename(raw: unknown, fallback: string, language: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  if (raw.includes('/') || raw.includes('\\') || raw.includes('..')) return fallback;
  const cleaned = sanitizeFilename(raw).slice(0, 80);
  // Piston's Java runner requires the filename to match the public class name if provided.
  if (!cleaned) return fallback;
  if (language === 'java' && !cleaned.endsWith('.java')) return fallback;
  return cleaned;
}

export function createCodeRunnerRoutes() {
  const router = Router();
  let cachedRuntimes: { fetchedAt: number; baseUrl: string; runtimes: PistonRuntime[] } | null = null;

  function getBaseUrl(): string {
    return (process.env.CODE_RUNNER_API_URL ?? '').trim().replace(/\/+$/, '');
  }

  async function fetchRuntimes(baseUrl: string): Promise<PistonRuntime[]> {
    const now = Date.now();
    if (
      cachedRuntimes &&
      cachedRuntimes.baseUrl === baseUrl &&
      now - cachedRuntimes.fetchedAt < RUNTIMES_CACHE_TTL_MS
    ) {
      return cachedRuntimes.runtimes;
    }

    const res = await fetch(`${baseUrl}/api/v2/runtimes`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new Error(`Piston runtimes check failed (${res.status})`);
    }
    const data = await res.json();
    const runtimes = Array.isArray(data) ? (data as PistonRuntime[]) : [];
    cachedRuntimes = { fetchedAt: now, baseUrl, runtimes };
    return runtimes;
  }

  router.get('/api/code-runner/status', async (_req, res) => {
    const baseUrl = getBaseUrl();
    if (!baseUrl) {
      res.json({ enabled: false, available: false, languages: [] });
      return;
    }

    try {
      const runtimes = await fetchRuntimes(baseUrl);
      const languages = runtimes.map((r) => ({
        language: r.language,
        version: r.version,
        aliases: r.aliases ?? [],
      }));
      res.json({ enabled: true, available: true, languages });
    } catch {
      res.json({ enabled: true, available: false, languages: [] });
    }
  });

  router.post('/api/code-runner/execute', async (req, res) => {
    const baseUrl = getBaseUrl();
    if (!baseUrl) {
      res.status(503).json({
        error: 'Compiled language sandbox is not configured on this server (CODE_RUNNER_API_URL).',
      });
      return;
    }

    const rate = rateLimiter.check(`code_run:${req.userId}`, {
      limit: 15,
      windowMs: 60 * 1000,
    });
    if (!rate.allowed) {
      res.status(429).json({
        error: 'Too many code executions per minute. Please wait a moment.',
      });
      return;
    }

    const rawLang = typeof req.body?.language === 'string' ? req.body.language : '';
    const langMeta = resolveRemoteLanguage(rawLang);
    if (!langMeta) {
      res.status(400).json({
        error: `Language "${rawLang || 'unknown'}" is not supported by the remote sandbox.`,
      });
      return;
    }

    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    if (Buffer.byteLength(code, 'utf-8') > MAX_REMOTE_CODE_BYTES) {
      res.status(400).json({
        error: `Code exceeds maximum allowed size of ${Math.round(MAX_REMOTE_CODE_BYTES / 1024)} KB.`,
      });
      return;
    }

    const stdin = typeof req.body?.stdin === 'string' ? req.body.stdin : '';
    if (Buffer.byteLength(stdin, 'utf-8') > MAX_REMOTE_STDIN_BYTES) {
      res.status(400).json({
        error: `Stdin exceeds maximum allowed size of ${Math.round(MAX_REMOTE_STDIN_BYTES / 1024)} KB.`,
      });
      return;
    }

    let runtime: PistonRuntime | null = null;
    try {
      const runtimes = await fetchRuntimes(baseUrl);
      runtime = findMatchingRuntime(runtimes, langMeta.pistonLanguage);
    } catch {
      res.status(503).json({
        error: 'Code runner sandbox (Piston) is currently unavailable.',
      });
      return;
    }

    if (!runtime) {
      res.status(400).json({
        error: `Runtime "${langMeta.pistonLanguage}" is not installed in the Piston container yet.`,
      });
      return;
    }

    const safeFilename = normalizeSafeFilename(
      req.body?.filename,
      langMeta.defaultFilename,
      langMeta.pistonLanguage,
    );

    const startedAt = Date.now();
    let pistonRes: Response;
    try {
      pistonRes = await fetch(`${baseUrl}/api/v2/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          language: runtime.language,
          version: runtime.version,
          files: [{ name: safeFilename, content: code }],
          stdin,
          args: [],
          compile_timeout: 10000,
          run_timeout: 5000,
          compile_memory_limit: 512 * 1024 * 1024,
          run_memory_limit: 256 * 1024 * 1024,
        }),
      });
    } catch (err: any) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      res.status(isTimeout ? 504 : 503).json({
        error: isTimeout
          ? 'Code execution timed out.'
          : 'Failed to reach the isolated code runner sandbox.',
      });
      return;
    }

    const durationMs = Date.now() - startedAt;
    if (!pistonRes.ok) {
      const detail = await pistonRes.text().catch(() => '');
      res.status(502).json({
        error: `Sandbox execution failed (${pistonRes.status}): ${truncateOutput(detail, 512)}`,
      });
      return;
    }

    const body = (await pistonRes.json()) as any;
    res.json({
      language: body.language || runtime.language,
      version: body.version || runtime.version,
      durationMs,
      compile: body.compile
        ? {
            stdout: truncateOutput(body.compile.stdout),
            stderr: truncateOutput(body.compile.stderr),
            output: truncateOutput(body.compile.output),
            code: body.compile.code ?? null,
            signal: body.compile.signal ?? null,
          }
        : null,
      run: {
        stdout: truncateOutput(body.run?.stdout),
        stderr: truncateOutput(body.run?.stderr),
        output: truncateOutput(body.run?.output),
        code: body.run?.code ?? null,
        signal: body.run?.signal ?? null,
      },
    });
  });

  return router;
}
