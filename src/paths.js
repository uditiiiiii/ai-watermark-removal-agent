import path from 'node:path';

export function safeRelative(value) {
  const raw = String(value || '').replaceAll('\\', '/');
  if (/^(?:\/|[a-z]:\/)/i.test(raw)) throw new Error(`Unsafe relative path: ${value}`);
  const normalized = path.posix.normalize(raw);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    throw new Error(`Unsafe relative path: ${value}`);
  }
  return normalized;
}

export function inside(root, relative) {
  const target = path.resolve(root, safeRelative(relative));
  const base = path.resolve(root) + path.sep;
  if (target !== path.resolve(root) && !target.startsWith(base)) throw new Error('Path escaped its root');
  return target;
}

export function outputForInput(inputPath, explicitOutput) {
  if (explicitOutput) return path.resolve(explicitOutput);
  const resolved = path.resolve(inputPath);
  const parsed = path.parse(resolved);
  return path.join(parsed.dir, 'Processed', parsed.ext ? '' : parsed.base);
}
