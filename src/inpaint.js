function neighbors(index, width, height) {
  const x = index % width, y = Math.floor(index / width), out = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const nx = x + dx, ny = y + dy;
    if (nx >= 0 && nx < width && ny >= 0 && ny < height) out.push(ny * width + nx);
  }
  return out;
}

export function inpaint(raw, width, height, channels, originalMask, passes = 3) {
  const pixels = Buffer.from(raw);
  const mask = new Uint8Array(originalMask);
  let remaining = 0;
  for (const v of mask) if (v) remaining++;
  let guard = width + height;

  while (remaining && guard-- > 0) {
    const fills = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      const known = neighbors(i, width, height).filter(n => !mask[n]);
      if (!known.length) continue;
      const values = new Array(channels).fill(0);
      let weightTotal = 0;
      for (const n of known) {
        const weight = 1;
        for (let c = 0; c < channels; c++) values[c] += pixels[n * channels + c] * weight;
        weightTotal += weight;
      }
      fills.push([i, values.map(v => Math.round(v / weightTotal))]);
    }
    if (!fills.length) break;
    for (const [i, values] of fills) {
      for (let c = 0; c < channels; c++) pixels[i * channels + c] = values[c];
      mask[i] = 0; remaining--;
    }
  }

  // Smooth only inside the original mask; pixels outside it remain byte-identical.
  for (let pass = 0; pass < passes; pass++) {
    const source = Buffer.from(pixels);
    for (let i = 0; i < originalMask.length; i++) {
      if (!originalMask[i]) continue;
      const ns = neighbors(i, width, height);
      for (let c = 0; c < Math.min(channels, 3); c++) {
        let total = source[i * channels + c] * 4, weight = 4;
        for (const n of ns) { total += source[n * channels + c]; weight++; }
        pixels[i * channels + c] = Math.round(total / weight);
      }
    }
  }
  return pixels;
}
