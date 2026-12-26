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

export async function POST(request) {
  const status = authorize(request.headers.get('authorization'));
  if (status !== 200) return authError(status);
  if (!permitsMutation({ origin: request.headers.get('origin'), fetchSite: request.headers.get('sec-fetch-site'),
    host: new URL(request.url).host })) return respond('Cross-site requests are blocked.', 403);
  const extension = request.headers.get('x-image-extension')?.toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(extension)) return respond('Unsupported file extension.', 415);
  if (request.headers.get('content-type') !== 'application/octet-stream') return respond('Send raw image bytes.', 415);
  if (Number(request.headers.get('content-length')) > limit) return respond('This image exceeds 4 MiB.', 413);
  if (processing) return respond('The processing engine is busy. Try again shortly.', 429);
  processing = true;
  let directory;
  try {
    const input = Buffer.from(await request.arrayBuffer());
    if (!input.length || input.length > limit) return respond('An image up to 4 MiB is required.', 413);
    directory = await fs.mkdtemp(path.join(tmpdir(), 'watermark-job-'));
    const source = path.join(directory, `in${extension}`);
    const destination = path.join(directory, `out${extension}`);
    await fs.writeFile(source, input);
    const original = await inspectImage(source, maxPixels).catch(() => null);
    if (!original) return respond('The live server could not decode this image.', 422);
    const { status: result, watermarkDetected, method, reason } = await processImage(source, destination, { advanced: true, maxPixels });
    const output = await inspectImage(destination);
    if (output.width !== original.width || output.height !== original.height || output.orientation !== original.orientation) {
      return respond('The restored image did not pass geometry checks.', 422);
    }
    const report = Buffer.from(JSON.stringify({ status: result, watermarkDetected, method, reason, original, output }));
    const image = await fs.readFile(destination);
    if (image.length > limit) return respond('The restored image exceeds the live download limit. Use the local dashboard for this file.', 413);
    return new Response(image, { headers: {
      'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
      'X-Restoration-Result': report.toString('base64')
    } });
  } catch {
    return respond('Processing failed. The original is available in your browser.', 500);
  } finally {
    processing = false;
    if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}
