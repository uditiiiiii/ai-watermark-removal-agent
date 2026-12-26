import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { authError, authorize, permitsMutation } from '../src/auth.js';
import { SUPPORTED_EXTENSIONS } from '../src/constants.js';
import { inspectImage, processImage } from '../src/image.js';

const limit = 4 * 1024 * 1024;
const maxPixels = 25_000_000;
const respond = (error, status) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
let processing = false;

async function restore(input, extension, onStage) {
  let directory;
  try {
    directory = await fs.mkdtemp(path.join(tmpdir(), 'watermark-job-'));
    const source = path.join(directory, `in${extension}`);
    const destination = path.join(directory, `out${extension}`);
    await fs.writeFile(source, input);
    onStage('scanning');
    const original = await inspectImage(source, maxPixels, { metadataOnly: true }).catch(() => null);
    if (!original) throw new Error('The live server could not read this image.');
    const { status: result, watermarkDetected, method, reason, output: confirmed } = await processImage(source, destination, {
      advanced: true, maxPixels, onStage, metadataOnly: true
    });
    const output = confirmed ?? await inspectImage(destination, maxPixels, { metadataOnly: true });
    if (output.width !== original.width || output.height !== original.height || output.orientation !== original.orientation) {
      throw new Error('The restored image did not pass geometry checks.');
    }
    const report = { status: result, watermarkDetected, method, reason, original, output };
    const image = result === 'processed' ? await fs.readFile(destination) : null;
    return { report, image };
  } finally {
    if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

function streamRestoration(files) {
  const encoder = new TextEncoder();
  let closed = false;
  const body = new ReadableStream({
    start(controller) {
      const send = event => {
        if (!closed) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
      };
      void (async () => {
        try {
          for (const [index, file] of files.entries()) {
            if (closed) break;
            try {
              const { report, image } = await restore(Buffer.from(await file.arrayBuffer()), path.extname(file.name),
                stage => send({ type: 'stage', index, stage }));
              if (image) {
                for (let offset = 0; offset < image.length && !closed; offset += 48 * 1024) {
                  send({ type: 'image', index, data: image.subarray(offset, offset + 48 * 1024).toString('base64') });
                }
              }
              send({ type: 'result', index, report, edited: Boolean(image) });
            } catch {
              send({ type: 'result', index, edited: false,
                report: { status: 'manual_review', reason: 'Processing failed. Your original was kept.' } });
            }
          }
        } finally {
          processing = false;
          if (!closed) controller.close();
        }
      })();
    },
    cancel() { closed = true; }
  });
  return new Response(body, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform' }
  });
}

export async function POST(request) {
  const status = authorize(request.headers.get('authorization'));
  if (status !== 200) return authError(status);
  if (!permitsMutation({ origin: request.headers.get('origin'), fetchSite: request.headers.get('sec-fetch-site'),
    host: new URL(request.url).host })) return respond('Cross-site requests are blocked.', 403);
  if (Number(request.headers.get('content-length')) > limit + 64 * 1024) return respond('The request exceeds the live upload limit.', 413);
  if (processing) return respond('The processing engine is busy. Try again shortly.', 429);
  processing = true;
  let streaming = false;
  try {
    const type = request.headers.get('content-type') ?? '';
    if (type.startsWith('multipart/form-data;')) {
      const files = (await request.formData()).getAll('images');
      if (!files.length || files.length > 3 || files.some(file => typeof file === 'string' ||
          !file.size || !SUPPORTED_EXTENSIONS.has(path.extname(file.name))) ||
          files.reduce((total, file) => total + file.size, 0) > limit) {
        return respond('Send one to three supported images totaling up to 4 MiB.', 413);
      }
      const response = streamRestoration(files);
      streaming = true;
      return response;
    }
    const extension = request.headers.get('x-image-extension')?.toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(extension) || type !== 'application/octet-stream') return respond('Send raw image bytes with a supported extension.', 415);
    const input = Buffer.from(await request.arrayBuffer());
    if (!input.length || input.length > limit) return respond('An image up to 4 MiB is required.', 413);
    const { report, image } = await restore(input, extension, () => {});
    if (image && image.length > limit) return respond('The restored image exceeds the live download limit.', 413);
    return new Response(image ?? input, { headers: {
      'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
      'X-Restoration-Result': Buffer.from(JSON.stringify(report)).toString('base64')
    } });
  } catch {
    return respond('Processing failed. The original is available in your browser.', 500);
  } finally {
    if (!streaming) processing = false;
  }
}
