import type { Express, Request, Response, NextFunction } from 'express';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { toNodeHandler } from 'better-auth/node';
import { username } from 'better-auth/plugins';
import { ilike, inArray, or, eq } from 'drizzle-orm';
import { getDb } from '../../../db/runtime.js';
import { rateLimiter } from '../../../services/rate-limit.service.js';
import { baUser, baSession, baAccount, baVerification } from './schema.js';
import {
  isEmailTransportConfigured,
  sendChangeEmailConfirmation,
  sendVerificationEmail,
} from './email.js';
import {
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  isValidUsername,
  normalizeDisplayUsername,
  normalizeUsername,
} from './username-rules.js';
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

function parseScopes(raw: string | undefined): string[] | undefined {
  if (!raw?.trim()) return undefined;
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function isEnabledFlag(raw: string | undefined): boolean {
  const val = raw?.trim().toLowerCase();
  if (val === 'false' || val === '0' || val === 'off' || val === 'no') return false;
  return true;
}

function buildSocialProviders() {
  const providers: {
    google?: {
      clientId: string;
      clientSecret: string;
      redirectURI?: string;
      hd?: string;
      scope?: string[];
    };
    github?: {
      clientId: string;
      clientSecret: string;
      redirectURI?: string;
      scope?: string[];
    };
  } = {};

  if (isEnabledFlag(process.env.GOOGLE_AUTH_ENABLED)) {
    const googleId =
      process.env.GOOGLE_AUTH_CLIENT_ID?.trim() || process.env.GOOGLE_CLIENT_ID?.trim();
    const googleSecret =
      process.env.GOOGLE_AUTH_CLIENT_SECRET?.trim() || process.env.GOOGLE_CLIENT_SECRET?.trim();
    if (googleId && googleSecret) {
      const redirectURI = process.env.GOOGLE_AUTH_REDIRECT_URI?.trim();
      const hd = process.env.GOOGLE_AUTH_HD?.trim();
      const scope = parseScopes(process.env.GOOGLE_AUTH_SCOPES);
      providers.google = {
        clientId: googleId,
        clientSecret: googleSecret,
        ...(redirectURI ? { redirectURI } : {}),
        ...(hd ? { hd } : {}),
        ...(scope ? { scope } : {}),
      };
    }
  }

  if (isEnabledFlag(process.env.GITHUB_AUTH_ENABLED)) {
    const githubId =
      process.env.GITHUB_CLIENT_ID?.trim() || process.env.GITHUB_AUTH_CLIENT_ID?.trim();
    const githubSecret =
      process.env.GITHUB_CLIENT_SECRET?.trim() || process.env.GITHUB_AUTH_CLIENT_SECRET?.trim();
    if (githubId && githubSecret) {
      const redirectURI = process.env.GITHUB_AUTH_REDIRECT_URI?.trim();
      const scope = parseScopes(process.env.GITHUB_AUTH_SCOPES);
      providers.github = {
        clientId: githubId,
        clientSecret: githubSecret,
        ...(redirectURI ? { redirectURI } : {}),
        ...(scope ? { scope } : {}),
      };
    }
  }

  return providers;
}

export function getPublicBetterAuthMeta() {
  const socialProviders = buildSocialProviders();
  return {
    provider: 'better-auth' as const,
    social: {
      google: Boolean(socialProviders.google),
      github: Boolean(socialProviders.github),
    },
    emailConfigured: isEmailTransportConfigured(),
    username: {
      minLength: USERNAME_MIN_LENGTH,
      maxLength: USERNAME_MAX_LENGTH,
    },
  };
}

export function mapBetterAuthUser(
  row: {
    id: string;
    name: string;
    username?: string | null;
    displayUsername?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    image?: string | null;
    role?: string | null;
  },
  includePrivate = false
): AuthUser {
  const role: 'admin' | 'user' =
    isConfiguredAdminId(row.id) || row.role === 'admin' ? 'admin' : 'user';
  const displayName = row.name || row.displayUsername || row.username || 'Unknown User';
  const handle = row.username || row.displayUsername || displayName;
  return {
    id: row.id,
    username: handle,
    ...(row.displayUsername ? { displayUsername: row.displayUsername } : {}),
    displayName,
    ...(includePrivate && row.email ? { email: row.email } : {}),
    ...(includePrivate && typeof row.emailVerified === 'boolean'
      ? { emailVerified: row.emailVerified }
      : {}),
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
    plugins: [
      username({
        minUsernameLength: USERNAME_MIN_LENGTH,
        maxUsernameLength: USERNAME_MAX_LENGTH,
        usernameNormalization: normalizeUsername,
        displayUsernameNormalization: normalizeDisplayUsername,
        // Fix better-auth@1.5.6 quirk: check uniqueness against normalized lowercase value.
        validationOrder: {
          username: 'post-normalization',
          displayUsername: 'post-normalization',
        },
        usernameValidator: (val) => isValidUsername(val),
        displayUsernameValidator: (val) => isValidUsername(val),
      }),
    ],
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    emailVerification: {
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await sendVerificationEmail({
          to: user.email,
          name: user.name,
          url,
        });
      },
    },
    socialProviders: buildSocialProviders(),
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ['google', 'github'],
      },
    },
    user: {
      changeEmail: {
        enabled: true,
        updateEmailWithoutVerification: false,
        sendChangeEmailConfirmation: async ({ user, newEmail, url }) => {
          await sendChangeEmailConfirmation({
            to: user.email,
            newEmail,
            name: user.name,
            url,
          });
        },
      },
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

function usernameAvailabilityRateLimit(req: Request, res: Response, next: NextFunction) {
  const key = `username-check:${req.ip || req.socket.remoteAddress || 'unknown'}`;
  const result = rateLimiter.check(key, { limit: 45, windowMs: 60 * 1000 });
  if (!result.allowed) {
    res.status(429).json({
      error: 'Too many username checks. Please wait a moment and try again.',
      code: 'RATE_LIMITED',
    });
    return;
  }
  next();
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

    // Public capability descriptor so UI stays aligned with runtime env vars without leaking secrets.
    app.get('/api/auth/providers', (_req, res) => {
      res.json(getPublicBetterAuthMeta());
    });

    // Rate-limit public username availability checks without consuming raw body stream.
    app.post('/api/auth/is-username-available', usernameAvailabilityRateLimit);

    // Express 4 catch-all mounted AFTER gdriveAuthRoutes and BEFORE express.json() / authMiddleware.
    app.all('/api/auth/*', toNodeHandler(auth));
  }

  async setPassword(
    headers: Record<string, string | string[] | undefined>,
    newPassword: string
  ): Promise<void> {
    const auth = this.getAuth();
    await auth.api.setPassword({
      headers: headersToWebHeaders(headers),
      body: { newPassword },
    });
  }

  async authenticate(input: AuthVerifyInput): Promise<AuthSession | null> {
    const auth = this.getAuth();
    const sessionData = await auth.api.getSession({
      headers: headersToWebHeaders(input.headers),
    });

    if (!sessionData?.user?.id) {
      return null;
    }

    const rawUser = sessionData.user as {
      id: string;
      name: string;
      email?: string | null;
      emailVerified?: boolean | null;
      image?: string | null;
      role?: string | null;
      username?: string | null;
      displayUsername?: string | null;
    };

    const user = mapBetterAuthUser(rawUser, true);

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
        username: baUser.username,
        displayUsername: baUser.displayUsername,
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
        username: baUser.username,
        displayUsername: baUser.displayUsername,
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
            username: baUser.username,
            displayUsername: baUser.displayUsername,
            image: baUser.image,
            role: baUser.role,
          })
          .from(baUser)
          .where(
            or(
              ilike(baUser.username, `%${query}%`),
              ilike(baUser.displayUsername, `%${query}%`),
              ilike(baUser.name, `%${query}%`),
              ilike(baUser.id, `%${query}%`)
            )
          )
          .limit(limit)
      : await db
          .select({
            id: baUser.id,
            name: baUser.name,
            username: baUser.username,
            displayUsername: baUser.displayUsername,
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
