import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import crypto from 'node:crypto';
import archiver from 'archiver';
import { fileURLToPath } from 'node:url';
import { JobRunner } from './runner.js';
import { ensureDir, extractZip, readJson, writeJson } from './files.js';
import { inside, safeRelative } from './paths.js';
import { lamaAvailable } from './lama.js';
import { authError, authorize, permitsMutation } from './auth.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runtime = path.join(root, 'runtime');
const incoming = path.join(runtime, 'incoming');
const jobsRoot = path.join(runtime, 'jobs');
await ensureDir(incoming);
await ensureDir(jobsRoot);
const upload = multer({ dest: incoming, limits: { fileSize: 1024 * 1024 * 1024, files: 10000 } });
const app = express();
const jobs = new Map();
const savedJobs = await fs.readdir(jobsRoot, { withFileTypes: true });
for (const entry of savedJobs) {
  if (!entry.isDirectory() || !/^[\da-f-]{36}$/i.test(entry.name)) continue;
  const id = entry.name;
  const jobRoot = path.join(jobsRoot, id);
  try {
    const report = await readJson(path.join(jobRoot, 'processing-report.json'));
    if (!report?.accountedFor || !Array.isArray(report.files)) continue;
    const details = await readJson(path.join(jobRoot, 'job.json'));
    const name = details?.name || report.files[0]?.relativePath?.split(/[\\/]/)[0] || 'Completed batch';
    jobs.set(id, {
      id, name, jobRoot, phase: 'completed', report,
      inputRoot: path.join(jobRoot, 'input'), outputRoot: path.join(jobRoot, 'Processed'),
      total: report.totalImagesFound, completed: report.files.length
    });
  } catch (error) {
    console.warn(`Could not restore a saved batch: ${error.message}`);
  }
}
app.use(async (req, res, next) => {
  if (process.env.DASHBOARD_PASSWORD || process.env.DASHBOARD_REQUIRE_PASSWORD === '1') {
    const status = authorize(req.get('authorization'));
    if (status !== 200) {
      const response = authError(status);
      response.headers.forEach((value, name) => res.set(name, value));
      return res.status(status).send(await response.text());
    }
    res.set('Cache-Control', 'no-store');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !permitsMutation({
    origin: req.get('origin'), fetchSite: req.get('sec-fetch-site'), host: req.get('host')
  })) return res.status(403).json({ error: 'Cross-site requests are blocked.' });
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(root, 'public')));
app.get('/api/restoration', async (req, res) => res.json({ advanced: await lamaAvailable() }));

function publicJob(job) {
  return { id: job.id, name: job.name, phase: job.runner?.paused && job.phase !== 'completed' ? 'paused' : job.phase, total: job.total, completed: job.completed, current: job.current, error: job.error, report: job.report };
}
function getJob(req) {
  const job = jobs.get(req.params.id);
  if (!job) { const error = new Error('Job not found'); error.status = 404; throw error; }
  return job;
}

app.get('/api/jobs', (req, res) => {
  const summaries = Array.from(jobs.values(), job => {
    const { id, name, phase, total, completed } = publicJob(job);
    return { id, name, phase, total, completed };
  });
  res.json(summaries.sort((a, b) => {
    const time = id => jobs.get(id).createdAt ?? Date.parse(jobs.get(id).report?.startedAt ?? 0);
    return time(b.id) - time(a.id);
  }));
});

app.post('/api/jobs', upload.array('files'), async (req, res, next) => {
  try {
    if (!req.files?.length) throw Object.assign(new Error('Choose at least one image, folder, or ZIP'), { status: 400 });
    const mode = req.body.mode || 'images';
    const paths = JSON.parse(req.body.paths || '[]');
    const id = crypto.randomUUID();
    const jobRoot = path.join(jobsRoot, id);
    const inputRoot = path.join(jobRoot, 'input');
    const outputRoot = path.join(jobRoot, 'Processed');
    await ensureDir(inputRoot);
    if (mode === 'zip') {
      if (req.files.length !== 1) throw Object.assign(new Error('Upload one ZIP at a time'), { status: 400 });
      await extractZip(req.files[0].path, inputRoot);
      await fs.unlink(req.files[0].path);
    } else {
      for (let index = 0; index < req.files.length; index++) {
        const file = req.files[index];
        const relative = safeRelative(paths[index] || file.originalname);
        const destination = inside(inputRoot, relative);
        await ensureDir(path.dirname(destination));
        try { await fs.rename(file.path, destination); }
        catch (error) {
          if (error.code === 'EXDEV') { await fs.copyFile(file.path, destination, fsSync.constants.COPYFILE_EXCL); await fs.unlink(file.path); }
          else throw error;
        }
      }
    }
    const job = { id, name: req.body.name || req.files[0].originalname, createdAt: Date.now(), jobRoot, inputRoot, outputRoot, phase: 'ready', total: 0, completed: 0 };
    await writeJson(path.join(jobRoot, 'job.json'), { name: job.name });
    jobs.set(id, job);
    res.status(201).json(publicJob(job));
  } catch (error) { next(error); }
});

app.post('/api/jobs/:id/start', async (req, res, next) => {
  try {
    const job = getJob(req);
    if (job.phase === 'processing' || job.phase === 'inventory') return res.json(publicJob(job));
    job.runner = new JobRunner({
      inputRoot: job.inputRoot, outputRoot: job.outputRoot,
      stateFile: path.join(job.jobRoot, 'state.json'), reportFile: path.join(job.jobRoot, 'processing-report.json'),
      options: { maxCoverage: 0.18, advanced: true },
      onProgress: update => Object.assign(job, update)
    });
    job.phase = 'inventory'; job.error = null;
    job.promise = job.runner.run().then(report => { job.report = report; job.phase = 'completed'; }).catch(error => { job.error = error.message; job.phase = 'failed'; });
    res.status(202).json(publicJob(job));
  } catch (error) { next(error); }
});

app.post('/api/jobs/:id/pause', (req, res, next) => { try { const job = getJob(req); if (['inventory', 'processing'].includes(job.phase)) job.runner.pause(); res.json(publicJob(job)); } catch (e) { next(e); } });
app.post('/api/jobs/:id/resume', (req, res, next) => { try { const job = getJob(req); if (job.runner?.paused) job.runner.resume(); res.json(publicJob(job)); } catch (e) { next(e); } });
app.get('/api/jobs/:id', async (req, res, next) => { try { const job = getJob(req); if (!job.report) job.report = await readJson(path.join(job.jobRoot, 'processing-report.json')); res.json(publicJob(job)); } catch (e) { next(e); } });

app.get('/api/jobs/:id/file', (req, res, next) => {
  try {
    const job = getJob(req);
    const base = req.query.side === 'output' ? job.outputRoot : job.inputRoot;
    const file = inside(base, String(req.query.path || ''));
    res.sendFile(file);
  } catch (error) { next(error); }
});

app.get('/api/jobs/:id/download', (req, res, next) => {
  try {
    const job = getJob(req);
    res.attachment('Processed.zip');
    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', next);
    archive.pipe(res);
    archive.directory(job.outputRoot, 'Processed');
    archive.finalize();
  } catch (error) { next(error); }
});
app.get('/api/jobs/:id/report', (req, res, next) => { try { const job = getJob(req); res.download(path.join(job.jobRoot, 'processing-report.json'), 'processing-report.json'); } catch (e) { next(e); } });

app.use((error, req, res, next) => {
  console.error(error);
  res.status(error.status || 500).json({ error: error.message || 'Unexpected error' });
});

const port = Number(process.env.WATERMARK_AGENT_PORT || 4177);
app.listen(port, '127.0.0.1', error => {
  if (error) {
    console.error(`Could not start the dashboard on port ${port}: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`AI Watermark Removal Agent: http://127.0.0.1:${port}`);
});
