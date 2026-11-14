import fs from 'node:fs';
import path from 'node:path';
import type { PickedImage } from '../../src/shared/types';

/** Largest image file accepted by the picker. The renderer shrinks it to a thumbnail. */
export const MAX_IMAGE_FILE_BYTES = 5 * 1024 * 1024;
/** Largest thumbnail (data URL length) stored with a connection or server. */
export const MAX_THUMBNAIL_LENGTH = 256 * 1024;

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'ico', 'bmp'];

const MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
};

/** Reads an image file as a data URL. */
export function readImageFile(filePath: string): PickedImage {
  const extension = path.extname(filePath).slice(1).toLowerCase();
  const mime = MIME_TYPES[extension];
  if (!mime) throw new Error(`Unsupported image type ".${extension}". Use ${IMAGE_EXTENSIONS.join(', ')}.`);
  const size = fs.statSync(filePath).size;
  if (size > MAX_IMAGE_FILE_BYTES) throw new Error(`The image is too large (${Math.round(size / 1024 / 1024)} MB). The limit is 5 MB.`);
  if (size === 0) throw new Error('The image file is empty.');
  return { name: path.basename(filePath), dataUrl: `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}` };
}

const THUMBNAIL = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

/**
 * Returns the thumbnail when it is a small raster-image data URL, otherwise `undefined`.
 * SVG is rejected here (the renderer converts every picked image to PNG first).
 */
export function sanitizeThumbnail(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_THUMBNAIL_LENGTH && THUMBNAIL.test(value) ? value : undefined;
}
