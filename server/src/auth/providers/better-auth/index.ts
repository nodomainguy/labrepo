import type { Express } from 'express';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { toNodeHandler } from 'better-auth/node';
import { eq, ilike, inArray, or } from 'drizzle-orm';
import { getDb } from '../../../db/runtime.js';
import { baUser, baSession, baAccount, baVerification } from './schema.js';
import {
  headersToWebHeaders,
  isConfiguredAdminId,
  type AuthProvider,
  type AuthSession,
  type AuthUser,
  type AuthVerifyInput,
} from '../../adapter.js';

function getTrustedOrigins(): string[] {
  const envOrigins = process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : [];
  const siteUrl = process.env.PUBLIC_SITE_URL?.trim();
  const defaults = [
    'http://localhost:4321',
    'http://localhost:3000',
    'http://127.0.0.1:4321',
    'http://127.0.0.1:3000',
  ];
  return Array.from(new Set([...defaults, ...envOrigins, ...(siteUrl ? [siteUrl] : [])]));
}

function buildSocialProviders() {
  const providers: Record<string, { clientId: string; clientSecret: string }> = {};

  const googleId = process.env.GOOGLE_AUTH_CLIENT_ID?.trim() || process.env.GOOGLE_CLIENT_ID?.trim();
  const googleSecret =
    process.env.GOOGLE_AUTH_CLIENT_SECRET?.trim() || process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (googleId && googleSecret) {
    providers.google = { clientId: googleId, clientSecret: googleSecret };
  }

  const githubId = process.env.GITHUB_CLIENT_ID?.trim();
  const githubSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (githubId && githubSecret) {
    providers.github = { clientId: githubId, clientSecret: githubSecret };
  }

  return providers;
}

function mapBetterAuthUser(
  row: { id: string; name: string; email?: string | null; image?: string | null; role?: string | null },
  includeEmail = false
): AuthUser {
  const role: 'admin' | 'user' =
    isConfiguredAdminId(row.id) || row.role === 'admin' ? 'admin' : 'user';
  const displayName = row.name || 'Unknown User';
  return {
    id: row.id,
    username: displayName,
    displayName,
    ...(includeEmail && row.email ? { email: row.email } : {}),
    avatarUrl: row.image || '',
    role,
  };
}

function createBetterAuthInstance() {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret && process.env.NODE_ENV === 'production') {
    throw new Error('BETTER_AUTH_SECRET is required in production when AUTH_PROVIDER=better-auth');
  }

  const baseURL =
    process.env.BETTER_AUTH_URL?.trim() ||
    process.env.PUBLIC_SITE_URL?.trim() ||
    `http://localhost:${process.env.PORT || 4321}`;

  const db = getDb();

  return betterAuth({
    appName: 'labrepo',
    baseURL,
    basePath: '/api/auth',
    secret: secret || 'dev-only-change-me-better-auth-secret-32chars',
    trustedOrigins: getTrustedOrigins(),
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: baUser,
        session: baSession,
        account: baAccount,
        verification: baVerification,
      },
    }),
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
    },
    socialProviders: buildSocialProviders(),
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: false,
          defaultValue: 'user',
          input: false,
        },
      },
    },
    advanced: {
      useSecureCookies: baseURL.startsWith('https://'),
    },
  });
}

export class BetterAuthProvider implements AuthProvider {
  readonly name = 'better-auth' as const;
  readonly usesBearerToken = false;
  private instance: ReturnType<typeof createBetterAuthInstance> | null = null;

  private getAuth() {
    if (!this.instance) {
      this.instance = createBetterAuthInstance();
    }
    return this.instance;
  }

  mountRoutes(app: Express): void {
    const auth = this.getAuth();
    // Express 4 catch-all mounted AFTER gdriveAuthRoutes and BEFORE express.json() / authMiddleware.
    app.all('/api/auth/*', toNodeHandler(auth));
  }

  async authenticate(input: AuthVerifyInput): Promise<AuthSession | null> {
    const auth = this.getAuth();
    const sessionData = await auth.api.getSession({
      headers: headersToWebHeaders(input.headers),
    });

    if (!sessionData?.user?.id) {
      return null;
    }

    const user = mapBetterAuthUser(
      {
        id: sessionData.user.id,
        name: sessionData.user.name,
        email: sessionData.user.email,
        image: sessionData.user.image,
        role: (sessionData.user as { role?: string | null }).role,
      },
      true
    );

    return {
      userId: user.id,
      sessionId: sessionData.session?.id,
      user,
    };
  }

  async getUserById(userId: string): Promise<AuthUser | null> {
    const db = getDb();
    const [row] = await db
      .select({
        id: baUser.id,
        name: baUser.name,
        image: baUser.image,
        role: baUser.role,
      })
      .from(baUser)
      .where(eq(baUser.id, userId))
      .limit(1);

    return row ? mapBetterAuthUser(row, false) : null;
  }

  async getUsersByIds(userIds: string[]): Promise<AuthUser[]> {
    if (userIds.length === 0) return [];
    const db = getDb();
    const rows = await db
      .select({
        id: baUser.id,
        name: baUser.name,
        image: baUser.image,
        role: baUser.role,
      })
      .from(baUser)
      .where(inArray(baUser.id, userIds));

    return rows.map((r) => mapBetterAuthUser(r, false));
  }

  async listUsers(opts?: { query?: string; limit?: number }): Promise<AuthUser[]> {
    const db = getDb();
    const limit = opts?.limit ?? 50;
    const query = opts?.query?.trim();

    const rows = query
      ? await db
          .select({
            id: baUser.id,
            name: baUser.name,
            image: baUser.image,
            role: baUser.role,
          })
          .from(baUser)
          .where(or(ilike(baUser.name, `%${query}%`), ilike(baUser.id, `%${query}%`)))
          .limit(limit)
      : await db
          .select({
            id: baUser.id,
            name: baUser.name,
            image: baUser.image,
            role: baUser.role,
          })
          .from(baUser)
          .limit(limit);

    // Never leak private email addresses in peer discovery.
    return rows.map((r) => mapBetterAuthUser(r, false));
  }

  async isAdmin(userId: string, preloadedUser?: AuthUser | null): Promise<boolean> {
    if (isConfiguredAdminId(userId)) return true;
    if (preloadedUser) return preloadedUser.role === 'admin';
    const user = await this.getUserById(userId);
    return user?.role === 'admin';
  }
}
