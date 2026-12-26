import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import bmp from 'bmp-js';
import { detectWatermark, boxesToMask } from './detector.js';
import { inpaint } from './inpaint.js';
import { copyExact, ensureDir } from './files.js';
import { inpaintLama, lamaAvailable, matchHousiey } from './lama.js';

async function decode(file, maxPixels = 268402689) {
  const ext = path.extname(file).toLowerCase();
  const input = await fs.readFile(file);
  if (ext === '.bmp') {
    if (input.length < 26 || input.toString('ascii', 0, 2) !== 'BM' || input.readUInt32LE(14) < 40 ||
        Math.abs(input.readInt32LE(18) * input.readInt32LE(22)) > maxPixels) throw new Error('Unsupported or oversized BMP');
    const decoded = bmp.decode(input);
    return { input, metadata: { width: decoded.width, height: decoded.height, format: 'bmp', channels: 4 }, raw: decoded.data, channels: 4 };
  }
  const instance = sharp(input, { failOn: 'none', limitInputPixels: maxPixels });
  const metadata = await instance.metadata();
  const { data, info } = await instance.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { input, metadata: { ...metadata, width: info.width, height: info.height, channels: info.channels }, raw: data, channels: info.channels };
}

async function encode(source, destination, decoded, pixels, mask) {
  const ext = path.extname(source).toLowerCase();
  await ensureDir(path.dirname(destination));
  if (ext === '.bmp') {
    await fs.writeFile(destination, bmp.encode({ data: pixels, width: decoded.metadata.width, height: decoded.metadata.height }).data);
    return;
  }
  const overlay = Buffer.alloc(decoded.metadata.width * decoded.metadata.height * 4);
  for (let i = 0; i < mask.length; i++) {
    overlay[i * 4] = pixels[i * decoded.channels];
    overlay[i * 4 + 1] = pixels[i * decoded.channels + Math.min(1, decoded.channels - 1)];
    overlay[i * 4 + 2] = pixels[i * decoded.channels + Math.min(2, decoded.channels - 1)];
    overlay[i * 4 + 3] = mask[i];
  }
  let pipeline = sharp(source, { failOn: 'none' })
    .composite([{ input: overlay, raw: { width: decoded.metadata.width, height: decoded.metadata.height, channels: 4 } }])
    .keepMetadata();
  if (ext === '.jpg' || ext === '.jpeg') pipeline = pipeline.removeAlpha().jpeg({ quality: 98, chromaSubsampling: '4:4:4', mozjpeg: true });
  else if (ext === '.png') pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
  else if (ext === '.webp') pipeline = pipeline.webp({ quality: 98, alphaQuality: 100, smartSubsample: true });
  else if (ext === '.tif' || ext === '.tiff') pipeline = pipeline.tiff({ compression: 'lzw', quality: 100 });
  else if (ext === '.avif' || ext === '.heic' || ext === '.heif') pipeline = pipeline.avif({ quality: 95, lossless: false });
  else throw new Error(`Encoding is not available for ${ext}`);
  await pipeline.toFile(destination);
}

export async function inspectImage(file, maxPixels, { metadataOnly = false } = {}) {
  if (metadataOnly && path.extname(file).toLowerCase() !== '.bmp') {
    const metadata = await sharp(file, { limitInputPixels: maxPixels }).metadata();
    if (!metadata.width || !metadata.height || (maxPixels && metadata.width * metadata.height > maxPixels)) {
      throw new Error('Unsupported or oversized image');
    }
    return { width: metadata.width, height: metadata.height, format: metadata.format, orientation: metadata.orientation || 1, channels: metadata.channels };
  }
  const decoded = await decode(file, maxPixels);
  return { width: decoded.metadata.width, height: decoded.metadata.height, format: decoded.metadata.format, orientation: decoded.metadata.orientation || 1, channels: decoded.channels };
}

export async function processImage(source, destination, options = {}) {
  const reportStage = options.onStage ?? (() => {});
  reportStage('scanning');
  let decoded;
  try { decoded = await decode(source, options.maxPixels); }
  catch (error) {
    await copyExact(source, destination);
    return { status: 'manual_review', watermarkDetected: false, reason: `decoder unavailable: ${error.message}` };
  }

  const { width, height, orientation } = decoded.metadata;
  const extension = path.extname(source).toLowerCase();
  const advancedFormat = ['.jpg', '.jpeg', '.png', '.webp'].includes(extension) &&
    (decoded.metadata.pages ?? 1) === 1 && decoded.channels >= 3 && (!orientation || orientation === 1);
  const useLama = options.advanced && advancedFormat && await lamaAvailable();
  const signature = options.advanced && advancedFormat
    ? await matchHousiey(decoded.input, width, height) : null;
  const detection = signature?.mask
    ? { found: true, safeToProcess: true, words: ['Housiey.com'], reason: 'matched the diagonal Housiey.com overlay', confidence: signature.confidence }
    : await detectWatermark(decoded.input, decoded.metadata, options);
  if (!detection.found) {
    await copyExact(source, destination);
    return { status: 'no_watermark', watermarkDetected: false, detection };
  }
  if (!detection.safeToProcess) {
    await copyExact(source, destination);
    return { status: 'manual_review', watermarkDetected: true, reason: detection.reason, detection };
  }

  if (signature?.mask && !useLama) {
    await copyExact(source, destination);
    return { status: 'manual_review', watermarkDetected: true, reason: 'local LaMa engine is unavailable', detection };
  }
  const mask = signature?.mask ?? boxesToMask(width, height, detection.boxes, options.feather ?? 2, decoded.raw, decoded.channels);
  const maskPixels = mask.reduce((sum, value) => sum + (value ? 1 : 0), 0);
  if (maskPixels < 16) {
    await copyExact(source, destination);
    return { status: 'manual_review', watermarkDetected: true, reason: 'text was detected but a safe pixel-level mask could not be isolated', detection };
  }
  if (useLama) {
    if (decoded.metadata.hasAlpha && mask.some((value, i) => value && decoded.raw[i * decoded.channels + decoded.channels - 1] < 255)) {
      await copyExact(source, destination);
      return { status: 'manual_review', watermarkDetected: true, reason: 'the mask overlaps transparent pixels', detection };
    }
    try {
      const restored = await inpaintLama(decoded, mask, signature?.crop, reportStage);
      // LaMa already feathered the changed pixels. Include their fringe during encoding.
      const encodeMask = Uint8Array.from(mask, (value, i) => {
        const offset = i * decoded.channels;
        return value || restored[offset] !== decoded.raw[offset] ||
          restored[offset + 1] !== decoded.raw[offset + 1] || restored[offset + 2] !== decoded.raw[offset + 2] ? 255 : 0;
      });
      await encode(source, destination, decoded, restored, encodeMask);
      reportStage('checking');
      const output = await inspectImage(destination, options.maxPixels, { metadataOnly: options.metadataOnly });
      if (output.width !== width || output.height !== height || output.orientation !== (orientation || 1)) {
        throw new Error('output dimensions or orientation changed');
      }
      const result = await fs.readFile(destination);
      const residual = signature?.mask
        ? ((await matchHousiey(result, width, height))?.confidence ?? 0) >= 0.24
        : (await detectWatermark(result, decoded.metadata, {
          ...options, ocrAngles: detection.detectedAngle ? [0, detection.detectedAngle] : [0]
        })).found;
      if (residual) throw new Error('a watermark was detected after inpainting');
      return { status: 'processed', watermarkDetected: true, method: 'LaMa (local)', detection, output };
    } catch (error) {
      await copyExact(source, destination);
      return { status: 'manual_review', watermarkDetected: true, reason: error.message, detection };
    }
  }
  reportStage('restoring');
  const best = inpaint(decoded.raw, width, height, decoded.channels, mask, 4);
  await encode(source, destination, decoded, best, mask);
  reportStage('checking');
  const output = await inspectImage(destination);
  if (output.width !== decoded.metadata.width || output.height !== decoded.metadata.height) throw new Error('output dimensions changed');
  return { status: 'processed', watermarkDetected: true, detection, output };
}
