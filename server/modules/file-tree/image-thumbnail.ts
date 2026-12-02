import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

import { AppError } from '@/shared/utils.js';

/** Used by File Tree's filesystem adapter to render a first-frame WebP from an authorized local image. */
export async function renderImageThumbnail(filePath: string, width: number): Promise<Buffer> {
  const file = await open(filePath, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size === 0 || stat.size > 64 * 1024 * 1024) {
      throw new AppError('Image is empty, too large, or not a regular file', { statusCode: 422, code: 'INVALID_THUMBNAIL_SOURCE' });
    }
    // Read only the measured length, even if another process is appending to the file.
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const { default: sharp } = await import('sharp');
    try {
      // A buffer gives an embedded SVG no filesystem base for relative external resources.
      return await sharp(bytes.subarray(0, offset), { limitInputPixels: 64_000_000, pages: 1 })
        .rotate().resize({ width, height: width * 3, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 78, effort: 3 }).toBuffer();
    } catch {
      throw new AppError('Image cannot be thumbnailed', { statusCode: 422, code: 'UNSUPPORTED_THUMBNAIL' });
    }
  } finally {
    await file.close();
  }
}
