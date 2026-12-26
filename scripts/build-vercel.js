import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs/promises';

const require = createRequire(import.meta.url);
const fflate = path.resolve(path.dirname(require.resolve('fflate')), '../esm/browser.js');
const output = new URL('../public/vendor/', import.meta.url);
await fs.mkdir(output, { recursive: true });
await fs.copyFile(fflate, new URL('fflate.js', output));
