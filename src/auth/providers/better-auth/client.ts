import { createAuthClient } from 'better-auth/client';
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
  fetchOptions: {
    credentials: 'include',
  },
});

function mapSessionUser(raw: any): ClientAuthUser | null {
  if (!raw?.id) return null;
  const role: 'admin' | 'user' = raw.role === 'admin' ? 'admin' : 'user';
  return {
    id: raw.id,
    username: raw.name || undefined,
    displayName: raw.name || undefined,
    email: raw.email || undefined,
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
    this.readyPromise = baClient
      .getSession()
      .then((res) => {
        const user = mapSessionUser((res as any)?.data?.user);
        this.cachedUser = user;
        return user;
      })
      .catch(() => {
        this.cachedUser = null;
        return null;
      })
      .finally(() => {
        this.readyPromise = null;
      });
    return this.readyPromise;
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

export { baClient };
const adapter = new BetterAuthClientAdapter();
export default adapter;
