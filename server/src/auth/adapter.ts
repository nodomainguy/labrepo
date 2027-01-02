import type { Express } from 'express';

export type AuthProviderName = 'clerk' | 'better-auth' | 'dev';

export interface AuthUser {
  id: string;
  username: string;
  displayUsername?: string;
  displayName: string;
  email?: string;
  emailVerified?: boolean;
  avatarUrl: string;
  role: 'admin' | 'user';
}

export interface AuthSession {
  userId: string;
  sessionId?: string;
  user?: AuthUser;
}

export interface AuthVerifyInput {
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
  handshakeAuth?: Record<string, unknown>;
}

export interface AuthProvider {
  readonly name: AuthProviderName;
  readonly usesBearerToken: boolean;
  /**
   * Optional hook for providers that expose HTTP endpoints (e.g. Better Auth at /api/auth/*).
   * Called in server/src/index.ts after GDrive routes and before global authMiddleware.
   */
  mountRoutes?(app: Express): void | Promise<void>;
  /**
   * Single authentication entry point shared by Express HTTP middleware and Socket.IO handshake.
   * Returns null when no valid session/token is present.
   */
  authenticate(input: AuthVerifyInput): Promise<AuthSession | null>;
  /** Fetch a single public user profile by canonical ID. */
  getUserById(userId: string): Promise<AuthUser | null>;
  /** Fetch multiple public user profiles by canonical IDs. */
  getUsersByIds(userIds: string[]): Promise<AuthUser[]>;
  /** List/search public user profiles for peer discovery. Must never leak private emails. */
  listUsers(opts?: { query?: string; limit?: number }): Promise<AuthUser[]>;
  /** Single source of truth for admin authorization. */
  isAdmin(userId: string, preloadedUser?: AuthUser | null): Promise<boolean>;
}

/**
 * Resolves the configured authentication provider name.
 * Explicit AUTH_PROVIDER always wins; otherwise defaults to 'dev' when ENV=development
 * and 'clerk' everywhere else to preserve full backwards compatibility.
 */
export function resolveConfiguredProviderName(
  env: Record<string, string | undefined> = process.env
): AuthProviderName {
  const explicit = env.AUTH_PROVIDER?.trim().toLowerCase();
  if (explicit === 'clerk' || explicit === 'better-auth' || explicit === 'dev') {
    return explicit;
  }
  if (explicit) {
    throw new Error(
      `Unsupported AUTH_PROVIDER "${explicit}". Expected one of: clerk, better-auth, dev.`
    );
  }
  if (env.ENV?.trim() === 'development') {
    return 'dev';
  }
  return 'clerk';
}

export function getConfiguredAdminIds(): string[] {
  return [process.env.ADMIN_USER_ID?.trim(), process.env.CLERK_ADMIN_USER_ID?.trim()].filter(
    (v): v is string => Boolean(v)
  );
}

export function isConfiguredAdminId(userId: string): boolean {
  if (!userId) return false;
  return getConfiguredAdminIds().includes(userId);
}

export function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      if (Array.isArray(value)) return value[0];
      return value;
    }
  }
  return undefined;
}

export function extractBearerOrQueryToken(input: AuthVerifyInput): string | undefined {
  const authHeader = getHeaderValue(input.headers, 'authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  const handshakeToken =
    typeof input.handshakeAuth?.token === 'string' ? input.handshakeAuth.token : undefined;
  const queryToken = typeof input.query?.token === 'string' ? input.query.token : undefined;

  const token = bearerToken || handshakeToken || queryToken;
  if (!token || token === 'null' || token === 'undefined') {
    return undefined;
  }
  return token;
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function headersToWebHeaders(
  headers: Record<string, string | string[] | undefined>
): Headers {
  const webHeaders = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) webHeaders.append(key, v);
    } else {
      webHeaders.set(key, value);
    }
  }
  return webHeaders;
}
