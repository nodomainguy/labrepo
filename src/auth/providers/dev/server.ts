import type { MiddlewareHandler } from 'astro';
import { loadEnv } from 'vite';

const env = loadEnv(import.meta.env.MODE, process.cwd(), '');
const ADMIN_USER_ID = env.ADMIN_USER_ID?.trim() || import.meta.env.ADMIN_USER_ID;
const CLERK_ADMIN_USER_ID = env.CLERK_ADMIN_USER_ID?.trim() || import.meta.env.CLERK_ADMIN_USER_ID;

const DEV_IDENTITIES = {
  devadmin: {
    userId: ADMIN_USER_ID || CLERK_ADMIN_USER_ID || 'mock_dev_admin',
    username: 'devadmin',
    displayName: 'Dev Admin',
    email: 'devadmin@local.test',
    role: 'admin' as const,
  },
  testuser: {
    userId: 'mock_test_user',
    username: 'testuser',
    displayName: 'Test User',
    email: 'testuser@local.test',
    role: 'user' as const,
  },
};

export function createAuthMiddleware(): MiddlewareHandler {
  return async (context, next) => {
    const cookieHeader = context.request.headers.get?.('cookie') || '';
    const match = cookieHeader.match(/devmode_role=(devadmin|testuser)/);
    const role = (match?.[1] || 'devadmin') as keyof typeof DEV_IDENTITIES;
    const identity = DEV_IDENTITIES[role];

    context.locals.authSession = {
      userId: identity.userId,
      sessionId: 'mock_session',
      user: {
        id: identity.userId,
        username: identity.username,
        displayName: identity.displayName,
        email: identity.email,
        role: identity.role,
      },
      isAdmin: identity.role === 'admin',
    };
    context.locals.devRole = role;

    return next();
  };
}
