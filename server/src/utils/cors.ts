const DEFAULT_CORS_ORIGINS = [
  'http://localhost:4321',
  'http://localhost:3000',
  'http://127.0.0.1:4321',
  'http://127.0.0.1:3000',
];

export function normalizeOrigin(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null') return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

export function getCorsOrigins(): string[] {
  const envOrigins = process.env.CORS_ORIGINS;
  const rawList = envOrigins
    ? envOrigins.split(',').map((o) => o.trim()).filter(Boolean)
    : DEFAULT_CORS_ORIGINS;

  return Array.from(
    new Set(
      rawList
        .map((o) => normalizeOrigin(o) ?? o.replace(/\/+$/, ''))
        .filter(Boolean),
    ),
  );
}

/**
 * Validates the browser origin used when initiating a direct-to-Google-Drive
 * resumable upload session so Google only emits CORS headers for allowlisted origins.
 */
export function resolveAllowedUploadOrigin(
  headers: {
    origin?: string | string[];
    referer?: string | string[];
  },
  allowedOrigins: string[] = getCorsOrigins(),
): string | null {
  const allowSet = new Set(allowedOrigins.map((o) => normalizeOrigin(o) ?? o));

  const rawOrigin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin;
  if (rawOrigin !== undefined) {
    const normalized = normalizeOrigin(rawOrigin);
    if (!normalized) return null;
    return allowSet.has(normalized) ? normalized : null;
  }

  const rawReferer = Array.isArray(headers.referer) ? headers.referer[0] : headers.referer;
  if (rawReferer !== undefined) {
    const normalized = normalizeOrigin(rawReferer);
    if (!normalized) return null;
    return allowSet.has(normalized) ? normalized : null;
  }

  const siteOrigin = normalizeOrigin(process.env.PUBLIC_SITE_URL);
  if (siteOrigin && allowSet.has(siteOrigin)) {
    return siteOrigin;
  }

  return null;
}
