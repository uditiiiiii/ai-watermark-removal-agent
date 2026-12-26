import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { SUPPORTED_EXTENSIONS } from './constants.js';
import { inside, safeRelative } from './paths.js';

export async function ensureDir(dir) { await fs.mkdir(dir, { recursive: true }); }

export async function sha256(file) {
  const data = await fs.readFile(file);
  return crypto.createHash('sha256').update(data).digest('hex');
}

export async function scanImages(root) {
  const output = [];
  let folders = 0;
  async function visit(dir) {
    folders++;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile() && SUPPORTED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        output.push({ full, relative: path.relative(root, full) });
      }
    }
  }
  await visit(root);
  return { images: output, folders };
}

export async function extractZip(zipPath, destination) {
  await ensureDir(destination);
  const zip = new AdmZip(zipPath);
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const relative = safeRelative(entry.entryName);
    const target = inside(destination, relative);
    await ensureDir(path.dirname(target));
    await fs.writeFile(target, entry.getData(), { flag: 'wx' }).catch(async (error) => {
      if (error.code !== 'EEXIST') throw error;
      throw new Error(`ZIP contains duplicate path: ${relative}`);
    });
  }
}

export async function copyExact(source, destination) {
  await ensureDir(path.dirname(destination));
  await fs.copyFile(source, destination);
  try {
    const stat = await fs.stat(source);
    await fs.utimes(destination, stat.atime, stat.mtime);
  } catch { /* timestamp preservation is best-effort */ }
}

export async function writeJson(file, value) {
  await ensureDir(path.dirname(file));
  const temp = `${file}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value, null, 2));
  await fs.rename(temp, file);
}

export async function readJson(file, fallback = null) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
