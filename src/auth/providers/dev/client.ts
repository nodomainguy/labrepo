import { readAuthBootstrap, type AuthStateListener, type ClientAuthAdapter, type ClientAuthUser, type SocketAuthOptions } from '../../types';

class DevClientAuthAdapter implements ClientAuthAdapter {
  readonly provider = 'dev' as const;
  private listeners = new Set<AuthStateListener>();

  async waitForReady(): Promise<ClientAuthUser | null> {
    return this.getUser();
  }

  getUser(): ClientAuthUser | null {
    const bootstrap = readAuthBootstrap();
    return bootstrap?.user ?? null;
  }

  getUserId(): string | null {
    return this.getUser()?.id ?? null;
  }

  isSignedIn(): boolean {
    return Boolean(this.getUserId());
  }

  async getAuthHeaders(): Promise<Record<string, string>> {
    return {};
  }

  getCredentialsMode(): RequestCredentials {
    return 'include';
  }

  async getSocketAuthOptions(): Promise<SocketAuthOptions> {
    return { withCredentials: true };
  }

  async decorateProtectedUrl(url: string): Promise<string> {
    return url;
  }

  openSignIn(opts?: { redirectTo?: string }): void {
    window.location.href = opts?.redirectTo || '/dashboard';
  }

  openSignUp(opts?: { redirectTo?: string }): void {
    window.location.href = opts?.redirectTo || '/dashboard';
  }

  async signOut(opts?: { redirectTo?: string }): Promise<void> {
    document.cookie = 'devmode_role=; path=/; max-age=0';
    localStorage.removeItem('devmode_role');
    this.listeners.forEach((fn) => fn(null));
    window.location.href = opts?.redirectTo || '/';
  }

  onAuthChange(listener: AuthStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

const adapter = new DevClientAuthAdapter();
export default adapter;
