import type { MiddlewareHandler } from 'astro';
import { createAuthMiddleware } from '@auth/server-impl';

export const onAuthRequest: MiddlewareHandler = createAuthMiddleware();
