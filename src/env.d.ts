/// <reference path="../.astro/types.d.ts" />

declare const __LABREPO_AUTH_PROVIDER__: 'clerk' | 'better-auth' | 'dev';

declare namespace App {
  interface Locals {
    authSession?: import('./auth/types').ServerAuthSession;
    devRole?: 'devadmin' | 'testuser';
    // Present only when AUTH_PROVIDER=clerk; kept optional so non-Clerk builds stay typed.
    auth?: () => { userId: string | null; sessionId: string | null; [key: string]: any };
    currentUser?: () => Promise<any>;
  }
}

declare module '@auth/client-impl' {
  const adapter: import('./auth/types').ClientAuthAdapter;
  export default adapter;
}

declare module '@auth/server-impl' {
  import type { MiddlewareHandler } from 'astro';
  export function createAuthMiddleware(): MiddlewareHandler;
}

declare module '@auth/ui-sign-in' {
  const component: import('astro').AstroComponentFactory;
  export default component;
}

declare module '@auth/ui-sign-up' {
  const component: import('astro').AstroComponentFactory;
  export default component;
}

declare module '@auth/ui-account-menu' {
  const component: import('astro').AstroComponentFactory;
  export default component;
}

declare module '@auth/ui-modal' {
  const component: import('astro').AstroComponentFactory;
  export default component;
}

interface Window {
  API_BASE_URL?: string;
  MAX_UPLOAD_SIZE?: number;
  MAX_UPLOAD_SIZE_MB?: number;
}
