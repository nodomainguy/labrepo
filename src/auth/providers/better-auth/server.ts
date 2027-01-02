import type { MiddlewareHandler } from 'astro';
import { loadEnv } from 'vite';
import type { ClientAuthUser } from '../../types';

const env = loadEnv(import.meta.env.MODE, process.cwd(), '');
const ADMIN_USER_ID = env.ADMIN_USER_ID?.trim() || import.meta.env.ADMIN_USER_ID;
const CLERK_ADMIN_USER_ID = env.CLERK_ADMIN_USER_ID?.trim() || import.meta.env.CLERK_ADMIN_USER_ID;

function getBackendUrl(): string {
  return (
    process.env.INTERNAL_API_URL ||
    import.meta.env.INTERNAL_API_URL ||
    process.env.API_URL ||
    import.meta.env.API_URL ||
    'http://localhost:3001'
  ).replace(/\/$/, '');
}

export function createAuthMiddleware(): MiddlewareHandler {
  return async (context, next) => {
    const cookie = context.request.headers.get('cookie');
    let userId: string | null = null;
    let sessionId: string | null = null;
    let user: ClientAuthUser | null = null;
    let isAdmin = false;

    // Skip backend session lookup only for obviously static asset paths
    const path = context.url.pathname;
    const isStaticAsset = /\.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot|webp|map)$/.test(
      path
    );

    if (cookie && !isStaticAsset) {
      try {
        const res = await fetch(`${getBackendUrl()}/api/auth/get-session`, {
          method: 'GET',
          headers: { cookie },
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.user?.id) {
            userId = data.user.id;
            sessionId = data.session?.id ?? null;
            isAdmin =
              data.user.role === 'admin' ||
              userId === ADMIN_USER_ID ||
              userId === CLERK_ADMIN_USER_ID;
            user = {
              id: data.user.id,
              username: data.user.username || undefined,
              displayUsername: data.user.displayUsername || undefined,
              displayName: data.user.name || data.user.displayUsername || data.user.username || undefined,
              email: data.user.email || undefined,
              emailVerified:
                typeof data.user.emailVerified === 'boolean' ? data.user.emailVerified : undefined,
              avatarUrl: data.user.image || undefined,
              role: isAdmin ? 'admin' : 'user',
            };
          }
        }
      } catch {
        // Backend unreachable or no active session: treat as signed out.
      }
    }

    context.locals.authSession = {
      userId,
      sessionId,
      user,
      isAdmin,
    };

    return next();
  };
}
