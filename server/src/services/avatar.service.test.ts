import { describe, it } from 'node:test';
import assert from 'node:assert';
import sharp from 'sharp';
import {
  AVATAR_SIZE_PX,
  extractManagedAvatarKey,
  processAvatarImage,
} from './avatar.service.js';

describe('Avatar Sharp Processing Service', () => {
  it('crops non-square images to 256x256 WebP and strips EXIF metadata', async () => {
    const source = await sharp({
      create: {
        width: 600,
        height: 400,
        channels: 4,
        background: { r: 220, g: 38, b: 38, alpha: 1 },
      },
    })
      .withMetadata({ exif: { IFD0: { Artist: 'Test User' } } })
      .jpeg()
      .toBuffer();

    const result = await processAvatarImage(source);
    assert.strictEqual(result.contentType, 'image/webp');
    assert.strictEqual(result.extension, 'webp');

    const meta = await sharp(result.buffer).metadata();
    assert.strictEqual(meta.format, 'webp');
    assert.strictEqual(meta.width, AVATAR_SIZE_PX);
    assert.strictEqual(meta.height, AVATAR_SIZE_PX);
    assert.strictEqual(meta.exif, undefined, 'EXIF metadata must be stripped');
  });

  it('rejects empty or non-image buffers', async () => {
    await assert.rejects(() => processAvatarImage(Buffer.alloc(0)), /empty/i);
    await assert.rejects(() => processAvatarImage(Buffer.from('not an image')));
  });

  it('only extracts managed avatar storage keys under public/avatars/', () => {
    assert.strictEqual(
      extractManagedAvatarKey('/api/public/storage/public/avatars/abc-123.webp'),
      'public/avatars/abc-123.webp'
    );
    assert.strictEqual(
      extractManagedAvatarKey('https://lh3.googleusercontent.com/a/photo'),
      null
    );
    assert.strictEqual(
      extractManagedAvatarKey('/api/public/storage/public/seo/og-image.jpg'),
      null
    );
    assert.strictEqual(
      extractManagedAvatarKey('/api/public/storage/public/avatars/../secret'),
      null
    );
    assert.strictEqual(extractManagedAvatarKey(null), null);
  });
});
