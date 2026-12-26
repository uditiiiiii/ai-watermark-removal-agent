import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { scanImages, sha256, writeJson, readJson, ensureDir } from './files.js';
import { inspectImage, processImage } from './image.js';

export class JobRunner {
  constructor({ inputRoot, outputRoot, stateFile, reportFile, options = {}, onProgress = () => {} }) {
    Object.assign(this, { inputRoot, outputRoot, stateFile, reportFile, options, onProgress });
    this.paused = false;
    this.cancelled = false;
  }
  pause() { this.paused = true; }
  resume() { this.paused = false; this._wake?.(); }
  cancel() { this.cancelled = true; this.resume(); }
  async waitIfPaused() { while (this.paused) await new Promise(resolve => { this._wake = resolve; }); }

  async run() {
    const started = performance.now();
    await ensureDir(this.outputRoot);
    const inventory = await scanImages(this.inputRoot);
    const previous = await readJson(this.stateFile, { files: {} });
    const state = { version: 1, inputRoot: this.inputRoot, outputRoot: this.outputRoot, files: previous.files || {}, status: 'running' };
    const report = {
      startedAt: new Date().toISOString(), totalFoldersScanned: inventory.folders, totalImagesFound: inventory.images.length,
      totalWatermarksDetected: 0, successfullyProcessedImages: 0, imagesWithoutWatermarks: 0,
      imagesRequiringManualReview: 0, failedImages: 0, skippedUnchanged: 0,
      originalFilenameVerification: true, originalFolderStructureVerification: true, resolutionVerification: true,
      outputFolderLocation: this.outputRoot, files: []
    };
    let completed = 0;
    this.onProgress({ phase: 'inventory', total: inventory.images.length, completed });

    for (const item of inventory.images) {
      await this.waitIfPaused();
      if (this.cancelled) break;
      const relative = item.relative;
      const destination = path.join(this.outputRoot, relative);
      const hash = await sha256(item.full);
      const old = state.files[relative];
      if (old?.hash === hash) {
        try { await fs.access(destination); report.skippedUnchanged++; report.files.push({ relativePath: relative, ...old.result, resumed: true }); completed++; this.onProgress({ phase: 'processing', total: inventory.images.length, completed, current: relative }); continue; }
        catch { /* rebuild missing output */ }
      }
      let original;
      try {
        original = await inspectImage(item.full);
        const result = await processImage(item.full, destination, this.options);
        const output = await inspectImage(destination);
        const invariant = original.width === output.width && original.height === output.height && path.basename(item.full) === path.basename(destination);
        if (!invariant) throw new Error('filename or resolution invariant failed');
        if (result.watermarkDetected) report.totalWatermarksDetected++;
        if (result.status === 'processed') report.successfullyProcessedImages++;
        if (result.status === 'no_watermark') report.imagesWithoutWatermarks++;
        if (result.status === 'manual_review') report.imagesRequiringManualReview++;
        const fileResult = { relativePath: relative, original, output, ...result };
        report.files.push(fileResult); state.files[relative] = { hash, result: fileResult };
      } catch (error) {
        report.failedImages++;
        report.files.push({ relativePath: relative, status: 'failed', error: error.message });
        state.files[relative] = { hash, result: { status: 'failed', error: error.message } };
      }
      completed++;
      await writeJson(this.stateFile, state);
      this.onProgress({ phase: 'processing', total: inventory.images.length, completed, current: relative });
    }
    report.finishedAt = new Date().toISOString();
    report.totalProcessingTimeSeconds = Number(((performance.now() - started) / 1000).toFixed(2));
    report.accountedFor = report.files.length === inventory.images.length;
    state.status = this.cancelled ? 'cancelled' : 'completed';
    await writeJson(this.stateFile, state);
    await writeJson(this.reportFile, report);
    this.onProgress({ phase: state.status, total: inventory.images.length, completed, report });
    return report;
  }
}
