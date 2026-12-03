import { Buffer } from 'node:buffer';
import { apiError } from '../auth/auth.errors.js';

const MAX_FILES = 3;
const MAX_BYTES = 1024 * 1024;
const MAX_ENCODED_LENGTH = 4 * Math.ceil(MAX_BYTES / 3);
export const FEEDBACK_BODY_LIMIT = MAX_FILES * MAX_ENCODED_LENGTH + 16 * 1024;

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const jpegSignature = Buffer.from([255, 216, 255]);

function matchesImageSignature(type: string, content: Buffer): boolean {
  switch (type) {
    case 'image/png':
      return (
        content.length >= 33 &&
        content.subarray(0, 8).equals(pngSignature) &&
        content.readUInt32BE(8) === 13 &&
        content.toString('latin1', 12, 16) === 'IHDR'
      );
    case 'image/jpeg':
      return (
        content.length >= 5 &&
        content.subarray(0, 3).equals(jpegSignature) &&
        content.readUInt16BE(content.length - 2) === 0xffd9
      );
    case 'image/webp':
      return (
        content.length >= 20 &&
        content.toString('latin1', 0, 4) === 'RIFF' &&
        content.readUInt32LE(4) === content.length - 8 &&
        content.toString('latin1', 8, 12) === 'WEBP' &&
        ['VP8 ', 'VP8L', 'VP8X'].includes(content.toString('latin1', 12, 16))
      );
    default:
      return false;
  }
}

function invalidScreenshots() {
  return apiError(
    400,
    'INVALID_SCREENSHOTS',
    'Attach up to three PNG, JPEG, or WebP images of 1 MiB each',
  );
}

export function parseScreenshots(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_FILES)
    throw invalidScreenshots();

  return value.map((item: unknown) => {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      Object.keys(item).length !== 2 ||
      !('contentType' in item) ||
      typeof item.contentType !== 'string' ||
      !('data' in item) ||
      typeof item.data !== 'string' ||
      item.data.length > MAX_ENCODED_LENGTH
    )
      throw invalidScreenshots();

    const content = Buffer.from(item.data, 'base64');
    if (
      content.length > MAX_BYTES ||
      content.toString('base64') !== item.data ||
      !matchesImageSignature(item.contentType, content)
    )
      throw invalidScreenshots();
    return { contentType: item.contentType, content };
  });
}
