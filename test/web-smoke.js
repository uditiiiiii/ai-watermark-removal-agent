import fs from 'node:fs/promises';
import path from 'node:path';

const base = process.env.AGENT_URL || 'http://127.0.0.1:4177';
if (!process.env.DASHBOARD_PASSWORD) throw new Error('Set DASHBOARD_PASSWORD to the local test server password.');
const authorization = 'Basic ' + Buffer.from(`admin:${process.env.DASHBOARD_PASSWORD}`).toString('base64');
const request = (url, options = {}) => fetch(url, { ...options, headers: { ...options.headers, authorization } });
const files = [
  ['sample-input/Godrej_Project/Exterior Images/Front View.png', 'Godrej_Project/Exterior Images/Front View.png'],
  ['sample-input/Godrej_Project/Exterior Images/No Watermark.png', 'Godrej_Project/Exterior Images/No Watermark.png']
];
const form = new FormData();
form.append('mode', 'folder'); form.append('name', 'Godrej_Project');
form.append('paths', JSON.stringify(files.map(([, relative]) => relative)));
for (const [file] of files) form.append('files', new Blob([await fs.readFile(file)], { type: 'image/png' }), path.basename(file));
let response = await request(`${base}/api/jobs`, { method: 'POST', body: form });
if (!response.ok) throw new Error(await response.text());
let job = await response.json();
response = await request(`${base}/api/jobs/${job.id}/start`, { method: 'POST' });
if (!response.ok) throw new Error(await response.text());
for (let attempts = 0; attempts < 120; attempts++) {
  await new Promise(resolve => setTimeout(resolve, 250));
  response = await request(`${base}/api/jobs/${job.id}`); job = await response.json();
  if (job.phase === 'failed') throw new Error(job.error);
  if (job.phase === 'completed') break;
}
if (job.phase !== 'completed') throw new Error('Web job timed out');
if (!job.report.accountedFor || job.report.totalImagesFound !== 2 || job.report.successfullyProcessedImages !== 1) throw new Error(`Unexpected report: ${JSON.stringify(job.report)}`);
const zip = await request(`${base}/api/jobs/${job.id}/download`);
const zipBytes = (await zip.arrayBuffer()).byteLength;
if (!zip.ok || zipBytes === 0) throw new Error('ZIP download failed');
console.log(JSON.stringify({ jobId: job.id, images: job.report.totalImagesFound, processed: job.report.successfullyProcessedImages, noWatermark: job.report.imagesWithoutWatermarks, zip: zip.status, zipBytes }, null, 2));
