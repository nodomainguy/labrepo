import sharp from 'sharp';

export const AVATAR_SIZE_PX = 256;
export const AVATAR_WEBP_QUALITY = 82;
export const AVATAR_STORAGE_PREFIX = 'public/avatars/';
export const AVATAR_URL_PREFIX = '/api/public/storage/public/avatars/';

/**
 * Validates, auto-orients, strips EXIF/metadata, center-crops to a square,
 * and compresses a user profile picture to WebP using Sharp.
 */
export async function processAvatarImage(input: Buffer): Promise<{
  buffer: Buffer;
  contentType: string;
  extension: string;
}> {
  if (!input || input.length === 0) {
    throw new Error('Image file is empty.');
  }

  // sharp omits EXIF/ICC/XMP metadata by default (no .withMetadata() call).
  const buffer = await sharp(input, {
    limitInputPixels: 40_000_000,
    animated: false,
  })
    .rotate()
    .resize(AVATAR_SIZE_PX, AVATAR_SIZE_PX, {
      fit: 'cover',
      position: 'centre',
    })
    .webp({ quality: AVATAR_WEBP_QUALITY })
    .toBuffer();

  return {
    buffer,
    contentType: 'image/webp',
    extension: 'webp',
  };
}

/**
 * Extracts a safe managed storage key from an avatar URL so external OAuth
 * avatars (Google/GitHub URLs) or unrelated storage keys are never deleted.
 */
export function extractManagedAvatarKey(avatarUrl?: string | null): string | null {
  if (!avatarUrl || !avatarUrl.startsWith(AVATAR_URL_PREFIX)) return null;
  const key = avatarUrl.slice('/api/public/storage/'.length);
  if (!key.startsWith(AVATAR_STORAGE_PREFIX) || key.includes('..') || key.includes('\\')) {
    return null;
  }
  return key;
}
