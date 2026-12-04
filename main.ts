import { chmodSync, copyFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BYTES = 1024 * 1024;
const MAX_DIMENSION = 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function resolveImagePaths(): { source: string; outputDir: string; target: string } {
  const rootDir = dirname(fileURLToPath(import.meta.url));
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  return {
    source: resolve(rootDir, 'entry.png'),
    outputDir,
    target: join(outputDir, 'entry.png'),
  };
}

function inspectPngBounds(payload: Buffer): { width: number; height: number } {
  if (payload.length < 24 || !payload.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Source image does not begin with a valid PNG signature');
  }
  const ihdrTag = payload.subarray(12, 16).toString('ascii');
  if (ihdrTag !== 'IHDR') {
    throw new Error(`Expected IHDR chunk header, received ${ihdrTag}`);
  }
  const width = payload.readUInt32BE(16);
  const height = payload.readUInt32BE(20);
  if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error(`Image dimensions ${width}x${height} exceed ${MAX_DIMENSION}x${MAX_DIMENSION}`);
  }
  const trailer = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  if (!payload.subarray(payload.length - trailer.length).equals(trailer)) {
    throw new Error('Source image does not terminate with a valid PNG IEND chunk');
  }
  return { width, height };
}

function inspectJpegBounds(payload: Buffer): { width: number; height: number } {
  if (payload.length < 4 || payload[0] !== 0xff || payload[1] !== 0xd8) {
    throw new Error('Source image does not begin with a valid JPEG SOI marker');
  }
  if (payload[payload.length - 2] !== 0xff || payload[payload.length - 1] !== 0xd9) {
    throw new Error('Source image does not terminate with a valid JPEG EOI marker');
  }
  let offset = 2;
  while (offset + 4 <= payload.length) {
    if (payload[offset] !== 0xff) {
      throw new Error(`Unexpected byte while scanning JPEG segments at offset ${offset}`);
    }
    while (offset < payload.length && payload[offset] === 0xff) offset += 1;
    if (offset >= payload.length) break;
    const marker = payload[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > payload.length) break;
    const segLen = payload.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > payload.length) {
      throw new Error(`Invalid JPEG segment length ${segLen} at offset ${offset}`);
    }
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 7) {
      const height = payload.readUInt16BE(offset + 3);
      const width = payload.readUInt16BE(offset + 5);
      if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
        throw new Error(`Image dimensions ${width}x${height} exceed ${MAX_DIMENSION}x${MAX_DIMENSION}`);
      }
      return { width, height };
    }
    offset += segLen;
  }
  throw new Error('Could not locate a valid JPEG SOF dimension header');
}

function inspectImageBounds(payload: Buffer): { width: number; height: number } {
  if (payload.length >= 8 && payload.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return inspectPngBounds(payload);
  }
  if (payload.length >= 4 && payload[0] === 0xff && payload[1] === 0xd8) {
    return inspectJpegBounds(payload);
  }
  throw new Error('Source image must be a valid PNG or JPEG');
}

function main(): void {
  const { source, outputDir, target } = resolveImagePaths();
  const stat = statSync(source);
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES) {
    throw new Error(`Source image size ${stat.size} bytes is outside 1..${MAX_BYTES}`);
  }
  const data = readFileSync(source);
  inspectImageBounds(data);
  mkdirSync(outputDir, { recursive: true, mode: 0o755 });
  copyFileSync(source, target);
  try {
    chmodSync(target, 0o644);
  } catch {
    // Non-POSIX filesystems ignore mode bits cleanly.
  }
}

main();
