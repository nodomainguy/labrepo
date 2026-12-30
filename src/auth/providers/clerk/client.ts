import { appendQueryToken, readAuthBootstrap, type AuthStateListener, type ClientAuthAdapter, type ClientAuthUser, type SocketAuthOptions } from '../../types';

function getClerk(): any {
  return (window as any).Clerk;
}

function mapClerkUser(clerkUser: any, bootstrapRole?: 'admin' | 'user'): ClientAuthUser | null {
  if (!clerkUser?.id) return null;
  const fullName = [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(' ').trim();
  const isAdmin = clerkUser.publicMetadata?.role === 'admin' || bootstrapRole === 'admin';
  return {
    id: clerkUser.id,
    username: clerkUser.username || fullName || undefined,
    displayName: fullName || clerkUser.username || undefined,
    email: clerkUser.primaryEmailAddress?.emailAddress || clerkUser.emailAddresses?.[0]?.emailAddress,
    avatarUrl: clerkUser.imageUrl || undefined,
    role: isAdmin ? 'admin' : 'user',
  };
}

class ClerkClientAuthAdapter implements ClientAuthAdapter {
  readonly provider = 'clerk' as const;
  private readyPromise: Promise<ClientAuthUser | null> | null = null;
  private listeners = new Set<AuthStateListener>();
  private listenerAttached = false;

  private attachClerkListener() {
    if (this.listenerAttached) return;
    const c = getClerk();
    if (c && typeof c.addListener === 'function') {
      this.listenerAttached = true;
      c.addListener(() => {
        const user = this.getUser();
        this.listeners.forEach((fn) => fn(user));
      });
    }
  }

  waitForReady(): Promise<ClientAuthUser | null> {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = new Promise<ClientAuthUser | null>((resolve) => {
      let attempts = 0;
      const check = () => {
        const c = getClerk();
        const loaded = c && (typeof c.isReady === 'function' ? c.isReady() : c.loaded);
        if (loaded) {
          this.attachClerkListener();
          resolve(this.getUser());
          return;
        }
        attempts++;
        if (attempts >= 150) {
          resolve(this.getUser());
          return;
        }
        setTimeout(check, 80);
      };
      check();
    });
    return this.readyPromise;
  }

  getUser(): ClientAuthUser | null {
    const c = getClerk();
    const bootstrap = readAuthBootstrap();
    if (c?.user?.id) {
      return mapClerkUser(c.user, bootstrap?.isAdmin ? 'admin' : 'user');
    }
    return bootstrap?.user ?? null;
  }

  getUserId(): string | null {
    return this.getUser()?.id ?? getClerk()?.user?.id ?? null;
  }

  isSignedIn(): boolean {
    const c = getClerk();
    if (c?.session) return true;
    return Boolean(readAuthBootstrap()?.userId);
  }

  async getAuthHeaders(): Promise<Record<string, string>> {
    try {
      const token = await getClerk()?.session?.getToken?.();
      if (!token) return {};
      return { Authorization: `Bearer ${token}` };
    } catch {
      return {};
    }
  }

  getCredentialsMode(): RequestCredentials {
    return 'same-origin';
  }

  async getSocketAuthOptions(): Promise<SocketAuthOptions> {
    try {
      const token = await getClerk()?.session?.getToken?.();
      if (!token) return {};
      return { auth: { token } };
    } catch {
      return {};
    }
  }

  async decorateProtectedUrl(url: string): Promise<string> {
    try {
      const token = await getClerk()?.session?.getToken?.();
      if (!token) return url;
      return appendQueryToken(url, token);
    } catch {
      return url;
    }
  }

  openSignIn(opts?: { redirectTo?: string }): void {
    const target = opts?.redirectTo || '/dashboard';
    const c = getClerk();
    if (c && typeof c.openSignIn === 'function') {
      c.openSignIn({ fallbackRedirectUrl: target, forceRedirectUrl: target });
    } else {
      window.location.href = target;
    }
  }

  openSignUp(opts?: { redirectTo?: string }): void {
    const target = opts?.redirectTo || '/dashboard';
    const c = getClerk();
    if (c && typeof c.openSignUp === 'function') {
      c.openSignUp({ fallbackRedirectUrl: target, forceRedirectUrl: target });
    } else {
      window.location.href = target;
    }
  }

  async signOut(opts?: { redirectTo?: string }): Promise<void> {
    const target = opts?.redirectTo || '/';
    const c = getClerk();
    if (c && typeof c.signOut === 'function') {
      await c.signOut({ redirectUrl: target });
    } else {
      window.location.href = target;
    }
  }

  onAuthChange(listener: AuthStateListener): () => void {
    this.listeners.add(listener);
    this.attachClerkListener();
    return () => {
      this.listeners.delete(listener);
    };
  }
}

const adapter = new ClerkClientAuthAdapter();
export default adapter;
