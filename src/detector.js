import sharp from 'sharp';
import { PROTECTED_TEXT, WATERMARK_HINT } from './constants.js';
import { recognizeWords } from './ocr.js';

function expand(box, width, height, amount) {
  return {
    x0: Math.max(0, Math.floor(box.x0 - amount)),
    y0: Math.max(0, Math.floor(box.y0 - amount)),
    x1: Math.min(width - 1, Math.ceil(box.x1 + amount)),
    y1: Math.min(height - 1, Math.ceil(box.y1 + amount))
  };
}

function boxArea(box) { return Math.max(0, box.x1 - box.x0 + 1) * Math.max(0, box.y1 - box.y0 + 1); }

export async function detectWatermark(inputBuffer, metadata, options = {}) {
  const width = metadata.width;
  const height = metadata.height;
  const maxSide = options.ocrMaxSide || 2200;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const scaledWidth = Math.round(width * scale), scaledHeight = Math.round(height * scale);
  const angles = options.ocrAngles ?? (options.diagonalDetection === false ? [0] : [0, 20, -20, 30, -30]);
  let words = [];
  let detectedAngle = 0;
  for (const angle of angles) {
    let pipeline = sharp(inputBuffer, { failOn: 'none' }).resize({ width: scaledWidth, height: scaledHeight, fit: 'fill' });
    if (angle) pipeline = pipeline.rotate(angle, { background: '#ffffff' });
    const { data: ocrImage, info } = await pipeline.greyscale().normalize().png().toBuffer({ resolveWithObject: true });
    const passWords = await recognizeWords(ocrImage);
    const radians = angle * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
    const mappedWords = passWords.map(word => {
      if (!angle) return word;
      const points = [
        [word.bbox.x0, word.bbox.y0], [word.bbox.x1, word.bbox.y0],
        [word.bbox.x0, word.bbox.y1], [word.bbox.x1, word.bbox.y1]
      ].map(([x, y]) => {
        const dx = x - info.width / 2, dy = y - info.height / 2;
        return [cos * dx + sin * dy + scaledWidth / 2, -sin * dx + cos * dy + scaledHeight / 2];
      });
      return { ...word, bbox: {
        x0: Math.min(...points.map(p => p[0])), y0: Math.min(...points.map(p => p[1])),
        x1: Math.max(...points.map(p => p[0])), y1: Math.max(...points.map(p => p[1]))
      }};
    });
    words.push(...mappedWords);
    if (mappedWords.some(word => word.confidence >= 35 && WATERMARK_HINT.test(word.text))) {
      detectedAngle = angle;
      break;
    }
  }
  const candidates = [];
  const protectedMatches = [];
  for (const word of words) {
    const mapped = {
      x0: word.bbox.x0 / scale, y0: word.bbox.y0 / scale,
      x1: word.bbox.x1 / scale, y1: word.bbox.y1 / scale
    };
    if (PROTECTED_TEXT.test(word.text)) {
      protectedMatches.push({ ...word, bbox: mapped });
      continue;
    }
    if (word.confidence >= 35 && WATERMARK_HINT.test(word.text)) candidates.push({ ...word, bbox: mapped });
  }

  const boxes = candidates.map(c => expand(c.bbox, width, height, Math.max(2, Math.round(height * 0.003))));
  const coverage = boxes.reduce((sum, box) => sum + boxArea(box), 0) / (width * height);
  const touchesProtected = boxes.some(a => protectedMatches.some(p => !(a.x1 < p.bbox.x0 || a.x0 > p.bbox.x1 || a.y1 < p.bbox.y0 || a.y0 > p.bbox.y1)));
  const unsafeCoverage = coverage > (options.maxCoverage ?? 0.18);

  return {
    found: boxes.length > 0,
    safeToProcess: boxes.length > 0 && !touchesProtected && !unsafeCoverage,
    boxes,
    words: candidates.map(c => c.text),
    detectedAngle,
    protectedWords: protectedMatches.map(p => p.text),
    coverage,
    reason: touchesProtected ? 'watermark mask overlaps protected project text' : unsafeCoverage ? 'detected region is too large for safe automatic restoration' : boxes.length ? 'high-confidence watermark text detected' : 'no high-confidence watermark detected'
  };
}

function median(values) {
  if (!values.length) return 0;
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

function otsu(values) {
  const hist = new Array(256).fill(0);
  for (const value of values) hist[Math.max(0, Math.min(255, Math.round(value)))]++;
  const total = values.length;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, weightB = 0, best = 0, threshold = 18;
  for (let i = 0; i < 256; i++) {
    weightB += hist[i]; if (!weightB) continue;
    const weightF = total - weightB; if (!weightF) break;
    sumB += i * hist[i];
    const meanB = sumB / weightB, meanF = (sum - sumB) / weightF;
    const score = weightB * weightF * (meanB - meanF) ** 2;
    if (score > best) { best = score; threshold = i; }
  }
  return Math.max(12, threshold);
}

export function boxesToMask(width, height, boxes, feather = 1, raw = null, channels = 4) {
  const mask = new Uint8Array(width * height);
  for (const box of boxes) {
    const x0 = Math.max(0, Math.floor(box.x0)), y0 = Math.max(0, Math.floor(box.y0));
    const x1 = Math.min(width - 1, Math.ceil(box.x1)), y1 = Math.min(height - 1, Math.ceil(box.y1));
    if (!raw) {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) mask[y * width + x] = 255;
      continue;
    }
    const ring = [[], [], []];
    const margin = 3;
    for (let x = x0; x <= x1; x++) for (const y of [Math.max(0, y0 - margin), Math.min(height - 1, y1 + margin)])
      for (let c = 0; c < 3; c++) ring[c].push(raw[(y * width + x) * channels + c]);
    for (let y = y0; y <= y1; y++) for (const x of [Math.max(0, x0 - margin), Math.min(width - 1, x1 + margin)])
      for (let c = 0; c < 3; c++) ring[c].push(raw[(y * width + x) * channels + c]);
    const background = ring.map(median);
    const distances = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = (y * width + x) * channels;
      distances.push(Math.sqrt((raw[i] - background[0]) ** 2 + (raw[i + 1] - background[1]) ** 2 + (raw[i + 2] - background[2]) ** 2));
    }
    const threshold = otsu(distances);
    let cursor = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (distances[cursor++] >= threshold) mask[y * width + x] = 255;
    // Keep the mask local to recognized glyphs; expansion below covers antialiased edges.
    const selected = distances.filter(value => value >= threshold).length / Math.max(1, distances.length);
    if (selected < 0.015 || selected > 0.70) {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) mask[y * width + x] = 0;
    }
  }
  for (let pass = 0; pass < feather; pass++) {
    const next = new Uint8Array(mask);
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (!mask[i] && (mask[i - 1] || mask[i + 1] || mask[i - width] || mask[i + width])) next[i] = 255;
    }
    mask.set(next);
  }
  return mask;
}
