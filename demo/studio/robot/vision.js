// Map the visible object-fit: cover rectangle, never the hidden margins.
export function crop(width, height, aspect, point) {
  const w = Math.min(width, height * aspect);
  const h = Math.min(height, width / aspect);
  const size = point ? 0.3 : 1;
  return [(width-w)/2 + w*((point?.x ?? .5)-size/2),
          (height-h)/2 + h*((point?.y ?? .5)-size/2), w*size, h*size];
}

export function measure(rgba, baseline) {
  const pixels = new Uint8Array(rgba.length / 4);
  let total = 0, changed = 0;
  for (let i=0, j=0; i<pixels.length; i++, j+=4) {
    const y = (54*rgba[j] + 183*rgba[j+1] + 19*rgba[j+2]) >> 8;
    pixels[i] = y;
    total += y;
    if (baseline && Math.abs(y - baseline[i]) >= 24) changed++;
  }
  return { pixels, light: Math.round(100*total/(255*pixels.length)),
    change: baseline ? Math.round(100*changed/pixels.length) : null };
}

// False colour encodes absolute luminance difference, never temperature.
export function paintDelta(current, baseline, out) {
  for (let i=0, j=0; i<current.length; i++, j+=4) {
    const diff = Math.abs(current[i]-baseline[i]);
    const energy = Math.min(1, Math.max(0, (diff-23)/100));
    out[j] = 255;
    out[j+1] = 74 + 154*energy;
    out[j+2] = 12 + 95*energy;
    out[j+3] = diff < 24 ? 0 : 80 + 130*energy;
  }
}
