import sharp from 'sharp';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(root, 'sample-input', 'Godrej_Project', 'Exterior Images');
await fs.mkdir(dir, { recursive: true });
const svg = `<svg width="1200" height="800" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#7fb3d5"/><stop offset="1" stop-color="#eef4f3"/></linearGradient></defs><rect width="1200" height="800" fill="url(#sky)"/><rect y="610" width="1200" height="190" fill="#8ba47d"/><rect x="210" y="170" width="780" height="470" rx="8" fill="#dad6cc"/><g fill="#526b79">${Array.from({length:6},(_,r)=>Array.from({length:9},(_,c)=>`<rect x="${260+c*78}" y="${220+r*60}" width="46" height="32"/>`).join('')).join('')}</g><text x="600" y="108" text-anchor="middle" font-family="Arial" font-weight="bold" font-size="76" fill="#273847" fill-opacity=".72">SAMPLE PREVIEW</text></svg>`;
await sharp(Buffer.from(svg)).png().toFile(path.join(dir, 'Front View.png'));
await sharp({ create: { width: 900, height: 650, channels: 3, background: '#e8e1d7' } }).png().toFile(path.join(dir, 'No Watermark.png'));
console.log(path.join(root, 'sample-input'));
