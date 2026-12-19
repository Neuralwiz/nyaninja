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

// A small immutable template prevents gradual drift onto the background.
// Zero-mean normalized correlation tolerates a change in exposure.
const WIDTH = 96, HEIGHT = 72, RADIUS = 5, SIDE = RADIUS*2+1;
const count = SIDE*SIDE;
function patch(frame, x, y, template, capture) {
  let sum = 0, squares = 0, dot = 0, j = 0;
  for (let row=y-RADIUS; row<=y+RADIUS; row++) {
    for (let col=x-RADIUS; col<=x+RADIUS; col++) {
      const v = frame[row*WIDTH+col];
      sum += v;
      squares += v*v;
      if (capture) template[j++] = v;
      else dot += v*template[j++];
    }
  }
  const norm = Math.sqrt(Math.max(0, squares-sum*sum/count));
  if (norm < 10*SIDE) return -1;
  if (!capture) return dot/norm;
  for (let i=0; i<count; i++) template[i] = (template[i]-sum/count)/norm;
  return 1;
}

export function anchor(frame, point) {
  const x = Math.round(point.x*WIDTH), y = Math.round(point.y*HEIGHT);
  const template = new Float32Array(count);
  if (patch(frame,x,y,template,true)<0) return null;
  return {x,y,template,misses:0};
}

export function follow(frame, lock) {
  const radius = lock.misses ? 13 : 8;
  let best = -1, x, y;
  const scores = [];
  for (let row=Math.max(11,lock.y-radius); row<=Math.min(61,lock.y+radius); row++) {
    for (let col=Math.max(15,lock.x-radius); col<=Math.min(81,lock.x+radius); col++) {
      const score = patch(frame,col,row,lock.template,false);
      scores.push({col,row,score});
      if (score>best) { best=score; x=col; y=row; }
    }
  }
  const ambiguous = scores.some(p => p.score>best-.075 && Math.hypot(p.col-x,p.row-y)>3);
  if (best < (lock.misses ? .88 : .78) || ambiguous) {
    lock.misses++;
    return null;
  }
  Object.assign(lock,{x,y,misses:0});
  return {x:x/WIDTH,y:y/HEIGHT};
}

// Sobel gradients on the visible patch. Clear borders on every frame.
export function paintEdges(p, out) {
  out.fill(0);
  for (let y=1;y<HEIGHT-1;y++) for (let x=1;x<WIDTH-1;x++) {
    const i=y*WIDTH+x, a=i-WIDTH, b=i+WIDTH;
    const dx=p[a+1]-p[a-1]+2*(p[i+1]-p[i-1])+p[b+1]-p[b-1];
    const dy=p[b-1]-p[a-1]+2*(p[b]-p[a])+p[b+1]-p[a+1];
    const strength=Math.abs(dx)+Math.abs(dy);
    if (strength<100) continue;
    const j=i*4;
    const dark=p[i]<140;
    out[j]=dark?124:0;
    out[j+1]=dark?255:37;
    out[j+2]=dark?236:54;
    out[j+3]=Math.min(255,strength-40);
  }
}
