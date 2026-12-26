import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';

const root = fileURLToPath(new URL('../', import.meta.url));
const engine = path.join(root, 'runtime', 'lama-engine');
const cloud = process.env.VERCEL === '1';
const model = cloud ? path.join(tmpdir(), 'watermark-lama-v1.onnx') : path.join(engine, 'lama_fp32.onnx');
const localRequire = createRequire(path.join(engine, 'package.json'));
async function loadRuntime() {
  return cloud ? (await import('onnxruntime-node')).default : localRequire('onnxruntime-node');
}
const size = 512;
let sessionPromise;
let sessionReady = false;
let signaturePromise;

export async function lamaAvailable() {
  try {
    if (cloud) await loadRuntime();
    else {
      await fs.access(model);
      localRequire.resolve('onnxruntime-node');
    }
    return true;
  } catch {
    return false;
  }
}

async function ensureModel() {
  if (!cloud) return;
  if ((await fs.stat(model).catch(() => null))?.size === 208044816) return;
  const url = 'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e/lama_fp32.onnx';
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok || !response.body) throw new Error('Could not download the pinned LaMa model');
  const temporary = `${model}.${process.pid}.partial`;
  const hash = createHash('sha256');
  let bytes = 0;
  const verify = new Transform({
    transform(chunk, encoding, done) {
      bytes += chunk.length;
      if (bytes > 208044816) return done(new Error('LaMa model is larger than expected'));
      hash.update(chunk);
      done(null, chunk);
    }
  });
  try {
    await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(temporary));
    if (bytes !== 208044816 || hash.digest('hex') !== '1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6') {
      throw new Error('LaMa model verification failed');
    }
    await fs.rename(temporary, model);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function getSession() {
  if (!sessionPromise) {
    sessionPromise = ensureModel().then(async () => {
      const ort = await loadRuntime();
      const session = await ort.InferenceSession.create(model, {
        executionProviders: ['cpu'], intraOpNumThreads: cloud ? 1 : 4
      });
      sessionReady = true;
      return { ort, session };
    }).catch(error => {
      sessionPromise = undefined;
      throw error;
    });
  }
  return sessionPromise;
}

const reference = { width: 1600, height: 1053, left: 470, top: 410, maskWidth: 660, maskHeight: 245 };

function getSignature() {
  signaturePromise ??= Promise.all(['refined-mask.png', 'overlay-mask.png'].map(file =>
    sharp(path.join(root, 'assets', 'housiey', file)).greyscale().raw().toBuffer()
  )).then(([refined, template]) => {
    const { maskWidth: w, maskHeight: h } = reference;
    const edges = [];
    const mask = Buffer.alloc(w * h);
    for (let y = 4; y < h - 4; y++) {
      for (let x = 4; x < w - 4; x++) {
        const i = y * w + x;
        if (refined[i] > 20 || template[i] > 75) {
          for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
              if (dx * dx + dy * dy <= 16) mask[(y + dy) * w + x + dx] = 255;
            }
          }
        }
        for (const step of [2, 2 * w]) {
          const jump = refined[i + step] - refined[i - step];
          if (Math.abs(jump) > 46) edges.push({ i, step, jump });
        }
      }
    }
    return { edges, mask };
  });
  return signaturePromise;
}

export async function matchHousiey(input, width, height) {
  if (width < 700 || Math.abs(width / height / (reference.width / reference.height) - 1) > 0.012) return null;
  const { edges, mask } = await getSignature();
  const { left, top, maskWidth, maskHeight } = reference;
  const margin = 16;
  const stride = maskWidth + margin * 2;
  const normalized = await sharp(input).greyscale()
    .resize(reference.width, reference.height, { fit: 'fill' }).raw().toBuffer();
  const gray = await sharp(normalized, {
    raw: { width: reference.width, height: reference.height, channels: 1 }
  }).extract({ left: left - margin, top: top - margin, width: stride, height: maskHeight + margin * 2 })
    .greyscale().raw().toBuffer();
  const compare = (dx, dy) => {
    let score = 0, power = 0, signalPower = 0;
    for (const { i, step, jump } of edges) {
      const origin = (Math.floor(i / maskWidth) + margin + dy) * stride + i % maskWidth + margin + dx;
      const delta = step === 2 ? 2 : 2 * stride;
      const difference = Math.max(-65, Math.min(65, gray[origin + delta] - gray[origin - delta]));
      score += difference * jump;
      power += difference ** 2;
      signalPower += jump ** 2;
    }
    return score / Math.sqrt(Math.max(1, power * signalPower));
  };
  let best = { dx: 0, dy: 0, confidence: compare(0, 0) };
  if (best.confidence < 0.85) {
    const consider = (dx, dy) => {
      const confidence = compare(dx, dy);
      if (confidence > best.confidence) best = { dx, dy, confidence };
    };
    for (let dy = -14; dy <= 14; dy += 2) {
      for (let dx = -14; dx <= 14; dx += 2) consider(dx, dy);
    }
    const coarse = best;
    for (let dy = coarse.dy - 1; dy <= coarse.dy + 1; dy++) {
      for (let dx = coarse.dx - 1; dx <= coarse.dx + 1; dx++) consider(dx, dy);
    }
  }
  const { dx, dy, confidence } = best;
  if (confidence < 0.54) return { confidence };
  const bounds = {
    left: Math.round((left + dx) * width / reference.width),
    top: Math.round((top + dy) * height / reference.height),
    width: Math.round(maskWidth * width / reference.width),
    height: Math.round(maskHeight * height / reference.height)
  };
  const scaled = await sharp(mask, { raw: { width: maskWidth, height: maskHeight, channels: 1 } })
    .resize(bounds.width, bounds.height, { fit: 'fill', kernel: 'nearest' }).greyscale().raw().toBuffer();
  const fullMask = new Uint8Array(width * height);
  for (let y = 0; y < bounds.height; y++) {
    fullMask.set(scaled.subarray(y * bounds.width, (y + 1) * bounds.width), (y + bounds.top) * width + bounds.left);
  }
  // Match the context crop used on the two original reference images.
  const crop = {
    left: Math.round((416 + dx) * width / reference.width),
    top: Math.round((141 + dy) * height / reference.height),
    width: Math.round(768 * width / reference.width), height: Math.round(768 * height / reference.height)
  };
  return { confidence, mask: fullMask, crop, offset: { x: dx, y: dy } };
}

function cropForMask(mask, width, height) {
  let x0 = width, y0 = height, x1 = 0, y1 = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % width, y = Math.floor(i / width);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const context = Math.max(384, Math.ceil(Math.max(x1 - x0 + 1, y1 - y0 + 1) * 1.28));
  const w = Math.min(width, context), h = Math.min(height, context);
  return {
    left: Math.max(0, Math.min(width - w, Math.floor((x0 + x1 - w) / 2))),
    top: Math.max(0, Math.min(height - h, Math.floor((y0 + y1 - h) / 2))),
    width: w, height: h
  };
}

export async function inpaintLama(decoded, mask, crop, onStage = () => {}) {
  if (!sessionReady) onStage('model_loading');
  const { ort, session } = await getSession();
  onStage('restoring');
  const { width, height } = decoded.metadata;
  const { channels, raw } = decoded;
  const box = crop ?? cropForMask(mask, width, height);
  const maskCrop = Buffer.alloc(box.width * box.height);
  for (let y = 0; y < box.height; y++) {
    const offset = (y + box.top) * width + box.left;
    maskCrop.set(mask.subarray(offset, offset + box.width), y * box.width);
  }
  const grayMask = () => sharp(maskCrop, { raw: { width: box.width, height: box.height, channels: 1 } }).greyscale();
  const smallMask = await grayMask().resize(size, size, { fit: 'fill', kernel: 'nearest' }).raw().toBuffer();
  const feather = await grayMask().blur(1).raw().toBuffer();
  const smallImage = await sharp(raw, { raw: { width, height, channels } }).extract(box)
    .resize(size, size, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
  const plane = size * size;
  const imageData = new Float32Array(plane * 3);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < plane; i++) imageData[c * plane + i] = smallImage[i * 3 + c] / 255;
  }
  const prediction = await session.run({
    image: new ort.Tensor('float32', imageData, [1, 3, size, size]),
    mask: new ort.Tensor('float32', Float32Array.from(smallMask, value => value ? 1 : 0), [1, 1, size, size])
  });
  const output = prediction[session.outputNames[0]].data;
  const interleaved = Buffer.alloc(plane * 3);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < plane; i++) interleaved[i * 3 + c] = Math.max(0, Math.min(255, Math.round(output[c * plane + i])));
  }
  const generated = await sharp(interleaved, { raw: { width: size, height: size, channels: 3 } })
    .resize(box.width, box.height, { fit: 'fill' }).raw().toBuffer();
  const pixels = Buffer.from(raw);
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < box.width; x++) {
      const local = y * box.width + x, global = (y + box.top) * width + x + box.left;
      const opacity = feather[local] / 255;
      if (!opacity) continue;
      for (let c = 0; c < 3; c++) {
        pixels[global * channels + c] = Math.round(generated[local * 3 + c] * opacity + raw[global * channels + c] * (1 - opacity));
      }
    }
  }
  return pixels;
}
