const batches = new Map();
const imageFormat = /\.(jpe?g|png|webp|bmp|tiff?|avif|hei[cf])$/i;
const byteLimit = 4 * 1024 * 1024;
const archiveLimit = 128 * 1024 * 1024;
const fileLimit = 300;
const groupLimit = 3;
let activeJob;

function safePath(value) {
  const name = value.replaceAll('\\', '/');
  if (name.split('/').some(segment => !segment || segment === '..' || segment === '.') ||
      /^[a-z]:/i.test(name) || /[\u0000-\u001f]/.test(name)) throw new Error('An upload contains an invalid path.');
  return name;
}

async function loadInputs(form) {
  const files = form.getAll('files');
  if (form.get('mode') !== 'zip') {
    const paths = JSON.parse(form.get('paths'));
    return files.map((file, i) => [safePath(paths[i] || file.name), file]).filter(([name]) => imageFormat.test(name));
  }
  if (files[0].size > archiveLimit) throw new Error('Live ZIP uploads are limited to 128 MiB.');
  const { unzipSync } = await import('./vendor/fflate.js');
  let expanded = 0;
  let count = 0;
  const unpacked = unzipSync(new Uint8Array(await files[0].arrayBuffer()), { filter: entry => {
    if (!imageFormat.test(entry.name)) return false;
    expanded += entry.originalSize;
    if (++count > fileLimit || expanded > archiveLimit) throw new Error('The ZIP exceeds the live batch limits.');
    return true;
  } });
  return Object.entries(unpacked).map(([name, bytes]) => [safePath(name), new Blob([bytes])]);
}

function reportFor(job, elapsed) {
  const files = job.files;
  const folderSet = new Set(files.map(file => file.relativePath.split('/').slice(0, -1).join('/')));
  return {
    files, totalImagesFound: job.total, totalFoldersScanned: folderSet.size,
    totalWatermarksDetected: files.filter(file => file.watermarkDetected).length,
    successfullyProcessedImages: files.filter(file => file.status === 'processed').length,
    imagesWithoutWatermarks: files.filter(file => file.status === 'no_watermark').length,
    imagesRequiringManualReview: files.filter(file => file.status === 'manual_review').length,
    failedImages: files.filter(file => file.status === 'failed').length,
    originalFilenameVerification: files.length === job.total,
    originalFolderStructureVerification: files.length === job.total,
    resolutionVerification: files.every(file => !file.original || (file.original.width === file.output?.width && file.original.height === file.output?.height)),
    accountedFor: files.length === job.total, totalProcessingTimeSeconds: Math.round(elapsed / 100) / 10
  };
}

function saveResult(job, relativePath, blob, result) {
  if (job.outputs.has(relativePath)) return;
  job.outputs.set(relativePath, blob);
  job.files.push({ relativePath, ...result });
  job.completed++;
}

function setStage(job, stage, relativePath) {
  if (job.stage === stage && job.current === relativePath) return;
  job.stage = stage;
  job.current = relativePath;
  job.stageStarted = Date.now();
}

async function restoreGroup(job, group) {
  const form = new FormData();
  for (const [relative, image] of group) {
    form.append('images', image, `input${imageFormat.exec(relative)[0].toLowerCase()}`);
  }
  setStage(job, 'uploading', group[0][0]);
  const response = await fetch('/api/process', {
    method: 'POST', body: form, signal: AbortSignal.timeout(295_000)
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.error || `Processing request failed (${response.status}).`);
  }
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    throw new Error('The server did not start a progress stream.');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const chunks = group.map(() => []);
  function handle(line) {
    if (!line) return;
    const { type, index, stage, report, data, edited } = JSON.parse(line);
    if (!Number.isInteger(index) || !group[index]) throw new Error('Invalid processing progress response.');
    const [relative, original] = group[index];
    if (type === 'stage') setStage(job, stage, relative);
    if (type === 'image') {
      setStage(job, 'receiving', relative);
      chunks[index].push(Uint8Array.from(atob(data), letter => letter.charCodeAt(0)));
    }
    if (type === 'result') {
      if (edited && !chunks[index].length) throw new Error('The restored photo was missing from the response.');
      saveResult(job, relative, edited ? new Blob(chunks[index]) : original, report);
    }
  }
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (pending + value).split('\n');
      pending = lines.pop();
      for (const line of lines) handle(line);
    }
    handle(pending);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (group.some(([name]) => !job.outputs.has(name))) throw new Error('The server ended processing before sending every result.');
}

async function processJob(job) {
  const started = performance.now();
  const inputs = Array.from(job.inputs);
  let offset = 0;
  while (offset < inputs.length) {
    if (job.phase === 'paused') await new Promise(resolve => { job.wake = resolve; });
    const [relative, image] = inputs[offset];
    if (image.size > byteLimit) {
      saveResult(job, relative, image, { status: 'manual_review', reason: 'This image exceeds the 4 MiB live limit. Use the local dashboard.' });
      offset++;
      continue;
    }
    const group = [];
    let bytes = 0;
    while (offset < inputs.length && group.length < groupLimit && bytes + inputs[offset][1].size <= byteLimit) {
      bytes += inputs[offset][1].size;
      group.push(inputs[offset++]);
    }
    try {
      await restoreGroup(job, group);
    } catch (error) {
      const reason = error.name === 'TimeoutError'
        ? 'Live processing exceeded its time limit. Your original was kept.'
        : error.message;
      for (const [name, original] of group) saveResult(job, name, original, { status: 'manual_review', reason });
    }
  }
  job.report = reportFor(job, performance.now() - started);
  job.phase = 'completed';
  activeJob = undefined;
}

function summary(job) {
  const { id, name, phase, total, completed, current, report, stage, stageStarted, error } = job;
  return { id, name, phase, total, completed, current, report, stage, stageStarted, error };
}

export async function cloudJobApi(url, options) {
  if (url === '/api/jobs' && options?.method === 'POST') {
    if (activeJob) throw new Error('A batch is already running. Finish or resume it before starting another.');
    const inputs = await loadInputs(options.body);
    const bytes = inputs.reduce((sum, [, blob]) => sum + blob.size, 0);
    if (!inputs.length || inputs.length > fileLimit || bytes > archiveLimit) throw new Error('Choose 1–300 supported images totaling up to 128 MiB.');
    const seen = new Set();
    for (const [name] of inputs) {
      if (seen.has(name.toLowerCase())) throw new Error('Two files have the same relative path.');
      seen.add(name.toLowerCase());
    }
    const id = crypto.randomUUID();
    const job = { id, name: String(options.body.get('name')), inputs: new Map(inputs),
      outputs: new Map(), files: [], total: inputs.length, completed: 0, phase: 'ready', urls: new Map() };
    batches.set(id, job);
    return summary(job);
  }
  if (url === '/api/jobs') return Array.from(batches.values(), summary).reverse();
  const [, id, action] = /^\/api\/jobs\/([^/]+)(?:\/(\w+))?$/.exec(url) || [];
  const job = batches.get(id);
  if (!job) throw new Error('Batch not found.');
  if (action === 'start' && job.phase === 'ready') {
    if (activeJob) throw new Error('A batch is already running.');
    activeJob = job.id;
    job.phase = 'processing';
    void processJob(job).catch(error => {
      job.phase = 'failed';
      job.error = error.message;
      activeJob = undefined;
    });
  }
  if (action === 'pause' && job.phase === 'processing') job.phase = 'paused';
  if (action === 'resume' && job.phase === 'paused') {
    job.phase = 'processing';
    job.wake?.();
    job.wake = undefined;
  }
  return summary(job);
}

function previewType(name) {
  const extension = imageFormat.exec(name)?.[1].toLowerCase();
  return ['jpg', 'jpeg'].includes(extension) ? 'image/jpeg' : `image/${extension || 'png'}`;
}

export function cloudImageUrl(id, side, name) {
  const job = batches.get(id);
  const key = `${side}:${name}`;
  const blob = (side === 'input' ? job.inputs : job.outputs).get(name);
  if (!blob) return '';
  if (!job.urls.has(key)) job.urls.set(key, URL.createObjectURL(blob.slice(0, blob.size, previewType(name))));
  return job.urls.get(key);
}

export async function downloadCloud(id, kind) {
  const job = batches.get(id);
  let blob;
  let name;
  if (kind === 'report') {
    blob = new Blob([JSON.stringify(job.report, null, 2)], { type: 'application/json' });
    name = 'processing-report.json';
  } else {
    const { zipSync } = await import('./vendor/fflate.js');
    const files = Object.create(null);
    for (const [relative, data] of job.outputs) files[`Processed/${relative}`] = new Uint8Array(await data.arrayBuffer());
    blob = new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' });
    name = 'Processed.zip';
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
