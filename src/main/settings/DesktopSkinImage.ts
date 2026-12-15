import { nativeImage } from 'electron';
import { crc32, deflateSync } from 'node:zlib';
import { ditherMask } from '../../shared/dither';
import { MAX_SKIN_MASK_BYTES } from '../../shared/skins';
import { packPngDimensions } from './SkinPackService';

function chunk(type: string, data: Buffer) {
  const buffer = Buffer.alloc(data.length + 12);
  buffer.writeUInt32BE(data.length);
  buffer.write(type, 4, 'ascii');
  data.copy(buffer, 8);
  buffer.writeUInt32BE(crc32(buffer.subarray(4, -4)), buffer.length - 4);
  return buffer;
}

// A 1-bit grayscale PNG with transparent black is lossless for the mask.
// Even random grain at 640 × 640 takes only 52 KB before compression.
function maskPng(pixels: Uint8ClampedArray, width: number, height: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 1;
  const stride = 1 + Math.ceil(width / 8); // One filter byte per scanline.
  const data = Buffer.alloc(stride * height);
  for (let y = 0, i = 3; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (!pixels[i]) continue;
      const byte = y * stride + 1 + (x >>> 3);
      data[byte] = data[byte]! | (128 >>> (x & 7));
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('tRNS', Buffer.alloc(2)), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))]);
}

/** Real desktop PNG decoding and mask preparation; never loaded by the Node core. */
export function preparePackBackground(bytes: Buffer): Buffer {
  const size = packPngDimensions(bytes, 8_000_000);
  const source = nativeImage.createFromBuffer(bytes);
  if (source.isEmpty()) throw new Error('The pack PNG could not be decoded.');
  const scale = Math.min(1, 640 / Math.max(size.width, size.height));
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  const bitmap = source.resize({ width, height, quality: 'best' }).toBitmap();
  if (bitmap.length !== width * height * 4) throw new Error('The pack PNG has an unsupported bitmap format.');
  const rgba = new Uint8ClampedArray(bitmap.length);
  for (let index = 0; index < bitmap.length; index += 4) {
    rgba[index] = bitmap[index + 2]!;
    rgba[index + 1] = bitmap[index + 1]!;
    rgba[index + 2] = bitmap[index]!;
    // NativeImage supplies premultiplied BGRA. Do not apply alpha twice.
    rgba[index + 3] = 255;
  }
  const mask = maskPng(ditherMask(rgba, width, height), width, height);
  if (mask.length > MAX_SKIN_MASK_BYTES) throw new Error('The processed background is too large. Use a simpler or smaller image.');
  return mask;
}
