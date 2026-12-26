import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { JobRunner } from './runner.js';
import { extractZip, ensureDir } from './files.js';
import { outputForInput } from './paths.js';
import { closeOcr } from './ocr.js';

function usage() {
  console.log('Usage: pnpm cli -- <image|folder|zip> [--output <folder>] [--max-coverage 0.18]');
}

const args = process.argv.slice(2);
if (!args.length || args.includes('--help')) { usage(); process.exit(0); }
const source = path.resolve(args[0]);
const outputFlag = args.indexOf('--output');
const coverageFlag = args.indexOf('--max-coverage');
const explicitOutput = outputFlag >= 0 ? args[outputFlag + 1] : null;
const stat = await fs.stat(source);
let inputRoot = source;
let tempRoot = null;
let outputRoot = outputForInput(source, explicitOutput);
if (stat.isFile() && path.extname(source).toLowerCase() === '.zip') {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'watermark-agent-'));
  inputRoot = path.join(tempRoot, 'input'); await extractZip(source, inputRoot);
  outputRoot = explicitOutput ? path.resolve(explicitOutput) : path.join(path.dirname(source), 'Processed', path.parse(source).name);
} else if (stat.isFile()) {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'watermark-agent-'));
  inputRoot = path.join(tempRoot, 'input'); await ensureDir(inputRoot);
  await fs.copyFile(source, path.join(inputRoot, path.basename(source)));
}
const reportDir = path.join(path.dirname(outputRoot), '.watermark-agent-reports');
await ensureDir(reportDir);
const runner = new JobRunner({
  inputRoot, outputRoot,
  stateFile: path.join(reportDir, `${path.basename(outputRoot)}.state.json`),
  reportFile: path.join(reportDir, `${path.basename(outputRoot)}.report.json`),
  options: { maxCoverage: coverageFlag >= 0 ? Number(args[coverageFlag + 1]) : 0.18 },
  onProgress: p => console.log(`[${p.phase}] ${p.completed ?? 0}/${p.total ?? '?'} ${p.current || ''}`)
});
try {
  const report = await runner.run();
  console.log(JSON.stringify({ output: outputRoot, report }, null, 2));
  process.exitCode = report.failedImages ? 2 : 0;
} finally {
  await closeOcr();
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
}
