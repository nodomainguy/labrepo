import { clerkMiddleware } from '@clerk/astro/server';
import type { MiddlewareHandler } from 'astro';
import { loadEnv } from 'vite';
import type { ClientAuthUser } from '../../types';

const env = loadEnv(import.meta.env.MODE, process.cwd(), '');
const ADMIN_USER_ID = env.ADMIN_USER_ID?.trim() || import.meta.env.ADMIN_USER_ID;
const CLERK_ADMIN_USER_ID = env.CLERK_ADMIN_USER_ID?.trim() || import.meta.env.CLERK_ADMIN_USER_ID;

export function createAuthMiddleware(): MiddlewareHandler {
  return clerkMiddleware(async (auth, context, next) => {
    const authObj = auth();
    const userId = authObj?.userId ?? null;
    const sessionId = authObj?.sessionId ?? null;

    let isAdmin = Boolean(
      userId && (userId === ADMIN_USER_ID || userId === CLERK_ADMIN_USER_ID)
    );
    let user: ClientAuthUser | null = null;

    if (userId) {
      let role: 'admin' | 'user' = isAdmin ? 'admin' : 'user';
      // Only fetch full Clerk user on admin route or when env admin ID didn't already grant admin
      if (context.url.pathname.startsWith('/admin') || context.url.pathname === '/dashboard') {
        try {
          const clerkUser = await context.locals.currentUser?.();
          if (clerkUser) {
            if (clerkUser.publicMetadata?.role === 'admin') {
              isAdmin = true;
              role = 'admin';
            }
            const displayName = [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(' ').trim();
            user = {
              id: clerkUser.id,
              username: clerkUser.username || displayName || undefined,
              displayName: displayName || clerkUser.username || undefined,
              email: clerkUser.emailAddresses?.[0]?.emailAddress,
              avatarUrl: clerkUser.imageUrl || undefined,
              role,
            };
          }
        } catch {
          // Non-fatal: keep lightweight session user below
        }
      }

      if (!user) {
        user = { id: userId, role };
      }
    }

    // Keep context.locals.auth intact for @clerk/astro/components internals.
    context.locals.authSession = {
      userId,
      sessionId,
      user,
      isAdmin,
    };

    return next();
  });
}
