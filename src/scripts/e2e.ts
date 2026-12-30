import { authClient } from '../auth/client';

export function arrayBufferToBase64(buffer: ArrayBuffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

export function base64ToArrayBuffer(base64: string) {
  const binary_string = window.atob(base64);
  const len = binary_string.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary_string.charCodeAt(i);
  }
  return bytes.buffer;
}

const syncedUsers = new Set<string>();
let inFlightSync: Promise<void> | null = null;

async function syncPublicKeyWithServer(publicKey: CryptoKey, userId: string): Promise<void> {
  const cacheKey = userId || '__anon__';
  if (syncedUsers.has(cacheKey)) return;
  if (inFlightSync) return inFlightSync;

  inFlightSync = (async () => {
    try {
      if (!authClient.isSignedIn()) return;
      const authHeaders = await authClient.getAuthHeaders();

      const exportedPub = await window.crypto.subtle.exportKey('spki', publicKey);
      const pubBase64 = arrayBufferToBase64(exportedPub);

      const res = await fetch(`${window.API_BASE_URL || ''}/api/keys`, {
        method: 'POST',
        credentials: authClient.getCredentialsMode(),
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ publicKey: pubBase64 }),
      });
      if (res.ok) {
        syncedUsers.add(cacheKey);
      }
    } catch (err) {
      console.warn('Failed to sync E2E public key:', err);
    } finally {
      inFlightSync = null;
    }
  })();

  return inFlightSync;
}

async function importStoredKeyPair(rawJson: string): Promise<CryptoKeyPair | null> {
  try {
    const jwks = JSON.parse(rawJson);
    if (!jwks?.privateJwk || !jwks?.publicJwk) return null;
    const privateKey = await window.crypto.subtle.importKey(
      'jwk',
      jwks.privateJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey', 'deriveBits']
    );
    const publicKey = await window.crypto.subtle.importKey(
      'jwk',
      jwks.publicJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      []
    );
    return { publicKey, privateKey };
  } catch {
    return null;
  }
}

export async function getOrGenerateKeyPair(): Promise<CryptoKeyPair | null> {
  if (!window.crypto || !window.crypto.subtle) return null;

  const userId: string = authClient.getUserId() || '';
  const scopedKey = userId ? `e2e_keypair_${userId}` : 'e2e_keypair';

  // 1. Try user-scoped keypair first
  const storedScoped = localStorage.getItem(scopedKey);
  if (storedScoped) {
    const imported = await importStoredKeyPair(storedScoped);
    if (imported) {
      await syncPublicKeyWithServer(imported.publicKey, userId);
      return imported;
    }
  }

  // 2. If user-scoped key doesn't exist yet, check if legacy 'e2e_keypair' matches this user's server key
  if (userId) {
    const legacyRaw = localStorage.getItem('e2e_keypair');
    if (legacyRaw) {
      const legacyPair = await importStoredKeyPair(legacyRaw);
      if (legacyPair) {
        try {
          if (authClient.isSignedIn()) {
            const authHeaders = await authClient.getAuthHeaders();
            const exportedPub = await window.crypto.subtle.exportKey('spki', legacyPair.publicKey);
            const legacyPubB64 = arrayBufferToBase64(exportedPub);
            const res = await fetch(`${window.API_BASE_URL || ''}/api/keys/${encodeURIComponent(userId)}`, {
              credentials: authClient.getCredentialsMode(),
              headers: authHeaders,
            }).catch(() => null);
            // If server already has this exact key OR has no key at all (404), adopt legacy for this user
            if (!res || res.status === 404 || (res.ok && (await res.json())?.publicKey === legacyPubB64)) {
              localStorage.setItem(scopedKey, legacyRaw);
              await syncPublicKeyWithServer(legacyPair.publicKey, userId);
              return legacyPair;
            }
          }
        } catch {}
      }
    }
  }

  // 3. Generate a fresh keypair for this user and publish its public key
  try {
    const keyPair = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveKey', 'deriveBits']
    );

    const privateJwk = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);
    const publicJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);
    localStorage.setItem(scopedKey, JSON.stringify({ privateJwk, publicJwk }));

    await syncPublicKeyWithServer(keyPair.publicKey, userId);
    return keyPair;
  } catch (err) {
    console.error('Key generation failed:', err);
    return null;
  }
}
