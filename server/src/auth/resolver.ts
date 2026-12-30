import {
  resolveConfiguredProviderName,
  type AuthProvider,
  type AuthProviderName,
} from './adapter.js';

let cachedProvider: AuthProvider | null = null;
let cachedProviderName: AuthProviderName | null = null;
let loadingPromise: Promise<AuthProvider> | null = null;
let isTestOverride = false;

async function instantiateProvider(name: AuthProviderName): Promise<AuthProvider> {
  if (
    name === 'dev' &&
    (process.env.ENV?.trim() === 'production' || process.env.NODE_ENV?.trim() === 'production')
  ) {
    throw new Error('Refusing to initialize DevAuthProvider in a production environment.');
  }

  switch (name) {
    case 'dev': {
      const { DevAuthProvider } = await import('./providers/dev.js');
      return new DevAuthProvider();
    }
    case 'better-auth': {
      const { BetterAuthProvider } = await import('./providers/better-auth/index.js');
      return new BetterAuthProvider();
    }
    case 'clerk': {
      const { ClerkAuthProvider } = await import('./providers/clerk.js');
      return new ClerkAuthProvider();
    }
  }
}

/**
 * Lazily loads and caches the active AuthProvider selected by AUTH_PROVIDER.
 * Provider modules are dynamically imported so unused SDKs are never initialized.
 */
export async function getAuthProvider(): Promise<AuthProvider> {
  if (isTestOverride && cachedProvider) {
    return cachedProvider;
  }
  const name = resolveConfiguredProviderName();
  if (cachedProvider && cachedProviderName === name) {
    return cachedProvider;
  }
  if (loadingPromise && cachedProviderName === name) {
    return loadingPromise;
  }
  cachedProviderName = name;
  loadingPromise = instantiateProvider(name).then((provider) => {
    cachedProvider = provider;
    loadingPromise = null;
    return provider;
  });
  return loadingPromise;
}

/**
 * Returns the active provider name without triggering provider initialization.
 */
export function getActiveAuthProviderName(): AuthProviderName {
  return resolveConfiguredProviderName();
}

/**
 * Overrides or clears the cached provider (used by automated tests).
 */
export function setAuthProviderForTesting(provider: AuthProvider | null): void {
  cachedProvider = provider;
  cachedProviderName = provider ? provider.name : null;
  loadingPromise = null;
  isTestOverride = provider !== null;
}
