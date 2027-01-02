import { createAuthClient } from 'better-auth/client';
import { usernameClient } from 'better-auth/client/plugins';
import {
  readAuthBootstrap,
  type AuthStateListener,
  type ClientAuthAdapter,
  type ClientAuthUser,
  type SocketAuthOptions,
} from '../../types';

const baClient = createAuthClient({
  baseURL: typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4321',
  basePath: '/api/auth',
  plugins: [usernameClient()],
  fetchOptions: {
    credentials: 'include',
  },
});

export interface BetterAuthProvidersMeta {
  provider: 'better-auth';
  social: {
    google: boolean;
    github: boolean;
  };
  emailConfigured: boolean;
  username: {
    minLength: number;
    maxLength: number;
  };
}

function mapSessionUser(raw: any): ClientAuthUser | null {
  if (!raw?.id) return null;
  const role: 'admin' | 'user' = raw.role === 'admin' ? 'admin' : 'user';
  const displayName = raw.name || raw.displayUsername || raw.username || undefined;
  return {
    id: raw.id,
    username: raw.username || undefined,
    displayUsername: raw.displayUsername || undefined,
    displayName,
    email: raw.email || undefined,
    emailVerified: typeof raw.emailVerified === 'boolean' ? raw.emailVerified : undefined,
    avatarUrl: raw.image || undefined,
    role,
  };
}

class BetterAuthClientAdapter implements ClientAuthAdapter {
  readonly provider = 'better-auth' as const;
  private cachedUser: ClientAuthUser | null | undefined = undefined;
  private readyPromise: Promise<ClientAuthUser | null> | null = null;
  private listeners = new Set<AuthStateListener>();

  private setUser(user: ClientAuthUser | null) {
    this.cachedUser = user;
    this.listeners.forEach((fn) => fn(user));
  }

  private hydrateFromBootstrap(): ClientAuthUser | null | undefined {
    const bootstrap = readAuthBootstrap();
    if (!bootstrap) return undefined;
    return bootstrap.user ?? null;
  }

  waitForReady(): Promise<ClientAuthUser | null> {
    if (this.cachedUser !== undefined) {
      return Promise.resolve(this.cachedUser);
    }
    const bootstrapped = this.hydrateFromBootstrap();
    if (bootstrapped !== undefined) {
      this.cachedUser = bootstrapped;
      return Promise.resolve(bootstrapped);
    }
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this.refreshSession().finally(() => {
      this.readyPromise = null;
    });
    return this.readyPromise;
  }

  async refreshSession(): Promise<ClientAuthUser | null> {
    try {
      const res = await baClient.getSession({
        query: { disableCookieCache: true },
      });
      const user = mapSessionUser((res as any)?.data?.user);
      this.setUser(user);
      return user;
    } catch {
      this.setUser(null);
      return null;
    }
  }

  getUser(): ClientAuthUser | null {
    if (this.cachedUser !== undefined) return this.cachedUser;
    const bootstrapped = this.hydrateFromBootstrap();
    if (bootstrapped !== undefined) {
      this.cachedUser = bootstrapped;
      return bootstrapped;
    }
    return null;
  }

  getUserId(): string | null {
    return this.getUser()?.id ?? null;
  }

  isSignedIn(): boolean {
    return Boolean(this.getUserId());
  }

  async getAuthHeaders(): Promise<Record<string, string>> {
    // Session travels via HttpOnly cookie automatically.
    return {};
  }

  getCredentialsMode(): RequestCredentials {
    return 'include';
  }

  async getSocketAuthOptions(): Promise<SocketAuthOptions> {
    return { withCredentials: true };
  }

  async decorateProtectedUrl(url: string): Promise<string> {
    // Clean URL — no token query parameter leakage when using HttpOnly cookies.
    return url;
  }

  openSignIn(opts?: { redirectTo?: string }): void {
    const redirectTo = opts?.redirectTo || '/dashboard';
    const openFn = (window as any).__labrepo_open_auth_modal;
    if (typeof openFn === 'function') {
      openFn('sign-in', redirectTo);
      return;
    }
    window.location.href = `/login?redirect=${encodeURIComponent(redirectTo)}`;
  }

  openSignUp(opts?: { redirectTo?: string }): void {
    const redirectTo = opts?.redirectTo || '/dashboard';
    const openFn = (window as any).__labrepo_open_auth_modal;
    if (typeof openFn === 'function') {
      openFn('sign-up', redirectTo);
      return;
    }
    window.location.href = `/signup?redirect=${encodeURIComponent(redirectTo)}`;
  }

  async signOut(opts?: { redirectTo?: string }): Promise<void> {
    try {
      await baClient.signOut();
    } finally {
      this.setUser(null);
      window.location.href = opts?.redirectTo || '/';
    }
  }

  onAuthChange(listener: AuthStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export async function fetchBetterAuthProviders(): Promise<BetterAuthProvidersMeta | null> {
  try {
    const res = await fetch('/api/auth/providers', { credentials: 'include' });
    if (!res.ok) return null;
    return (await res.json()) as BetterAuthProvidersMeta;
  } catch {
    return null;
  }
}

export async function setLocalPassword(newPassword: string): Promise<{ error?: string }> {
  const res = await fetch('/api/user/set-password', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newPassword }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { error: data.error || 'Failed to set password.' };
  }
  return {};
}

export { baClient };
const adapter = new BetterAuthClientAdapter();
export default adapter;
