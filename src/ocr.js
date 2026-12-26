import { createWorker } from 'tesseract.js';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let workerPromise;

function languagePath() {
  const pkg = require.resolve('@tesseract.js-data/eng/package.json');
  return path.join(path.dirname(pkg), '4.0.0_best_int');
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = createWorker('eng', 1, {
      langPath: languagePath(),
      gzip: true,
      cacheMethod: 'none',
      logger: () => {}
    }).then(async worker => {
      await worker.setParameters({ tessedit_pageseg_mode: '11', user_defined_dpi: '150', preserve_interword_spaces: '1' });
      return worker;
    });
  }
  return workerPromise;
}

function collectWords(data) {
  if (Array.isArray(data.words)) return data.words;
  const words = [];
  for (const block of data.blocks || [])
    for (const paragraph of block.paragraphs || [])
      for (const line of paragraph.lines || [])
        for (const word of line.words || []) words.push(word);
  return words;
}

export async function recognizeWords(buffer) {
  const worker = await getWorker();
  const result = await worker.recognize(buffer, {}, { blocks: true, text: true });
  return collectWords(result.data).map(word => ({
    text: String(word.text || '').trim(),
    confidence: Number(word.confidence ?? word.conf ?? 0),
    bbox: word.bbox
  })).filter(word => word.text && word.bbox);
}

export async function closeOcr() {
  if (!workerPromise) return;
  const worker = await workerPromise;
  workerPromise = undefined;
  await worker.terminate();
}
