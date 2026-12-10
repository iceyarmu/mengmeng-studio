import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { PNG } from 'pngjs';

const W = 864;
const H = 1152;
const PAD = 8;
const PARTS_DIR = path.resolve('public/models/mengmeng/parts');
const RIG_OUT = path.resolve('public/models/mengmeng/rig.json');
const SANITY_OUT = path.resolve('assets_raw/mengmeng/sanity_composite.png');

fs.mkdirSync(PARTS_DIR, { recursive: true });

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

async function loadRawRGBA(filePath) {
  const { data } = await sharp(filePath)
    .resize(W, H, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return new Uint8ClampedArray(data);
}

function createBuf() {
  return new Uint8ClampedArray(W * H * 4);
}

/**
 * Zero-halo white background removal with Chamfer distance erosion & interior RGB bleeding
 */
function removeWhiteBg(src, whiteThresh = 232, erodePx = 1.6, extraSoftFeather = 0) {
  const out = new Uint8ClampedArray(src);
  const visited = new Uint8Array(W * H);
  const queue = new Int32Array(W * H);
  let head = 0;
  let tail = 0;

  const isBgLike = (idx) => {
    const r = src[idx];
    const g = src[idx + 1];
    const b = src[idx + 2];
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return (minC >= whiteThresh && maxC - minC <= 26) || (lum >= 242 && maxC - minC <= 32);
  };

  for (let x = 0; x < W; x++) {
    for (const y of [0, H - 1]) {
      const p = y * W + x;
      if (!visited[p] && isBgLike(p * 4)) {
        visited[p] = 1;
        queue[tail++] = p;
      }
    }
  }
  for (let y = 0; y < H; y++) {
    for (const x of [0, W - 1]) {
      const p = y * W + x;
      if (!visited[p] && isBgLike(p * 4)) {
        visited[p] = 1;
        queue[tail++] = p;
      }
    }
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % W;
    const y = (p - x) / W;
    if (x > 0 && !visited[p - 1] && isBgLike((p - 1) * 4)) { visited[p - 1] = 1; queue[tail++] = p - 1; }
    if (x < W - 1 && !visited[p + 1] && isBgLike((p + 1) * 4)) { visited[p + 1] = 1; queue[tail++] = p + 1; }
    if (y > 0 && !visited[p - W] && isBgLike((p - W) * 4)) { visited[p - W] = 1; queue[tail++] = p - W; }
    if (y < H - 1 && !visited[p + W] && isBgLike((p + W) * 4)) { visited[p + W] = 1; queue[tail++] = p + W; }
  }

  const maxDist = Math.ceil(erodePx + extraSoftFeather + 5);
  const dist = new Float32Array(W * H);
  dist.fill(999);
  head = 0;
  tail = 0;
  for (let p = 0; p < W * H; p++) {
    if (visited[p]) {
      dist[p] = 0;
      queue[tail++] = p;
      out[p * 4 + 3] = 0;
    }
  }
  while (head < tail) {
    const p = queue[head++];
    const d = dist[p];
    if (d >= maxDist) continue;
    const x = p % W;
    const y = (p - x) / W;
    const dirs = [
      [-1, 0, 1], [1, 0, 1], [0, -1, 1], [0, 1, 1],
      [-1, -1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [1, 1, 1.414],
    ];
    for (const [dx, dy, cost] of dirs) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      const np = ny * W + nx;
      if (dist[np] > d + cost) {
        dist[np] = d + cost;
        queue[tail++] = np;
      }
    }
  }

  for (let p = 0; p < W * H; p++) {
    const d = dist[p];
    if (d === 0) continue;
    const i = p * 4;
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);

    let a = smoothstep(erodePx - 0.5, erodePx + 1.8 + extraSoftFeather, d);
    if (d <= erodePx + 3.5 && lum > 205 && sat < 55) {
      const whiteFactor = clamp((lum - 205) / 50, 0, 1);
      a *= 1 - whiteFactor * 0.85 * (1 - smoothstep(erodePx, erodePx + 3.5, d));
    }
    out[i + 3] = a < 0.015 ? 0 : clamp(Math.round(a * 255), 0, 255);
  }

  const solidThresh = erodePx + 2.6;
  for (let p = 0; p < W * H; p++) {
    const d = dist[p];
    if (d === 0 || d >= solidThresh) continue;
    const i = p * 4;
    if (out[i + 3] === 0) continue;
    const x = p % W;
    const y = (p - x) / W;
    let sr = 0, sg = 0, sb = 0, sw = 0;
    for (let oy = -4; oy <= 4; oy++) {
      const ny = y + oy;
      if (ny < 0 || ny >= H) continue;
      for (let ox = -4; ox <= 4; ox++) {
        const nx = x + ox;
        if (nx < 0 || nx >= W) continue;
        const np = ny * W + nx;
        if (dist[np] >= solidThresh) {
          const w = 1 / (ox * ox + oy * oy + 0.5);
          const ni = np * 4;
          sr += src[ni] * w;
          sg += src[ni + 1] * w;
          sb += src[ni + 2] * w;
          sw += w;
        }
      }
    }
    if (sw > 0) {
      const t = 1 - smoothstep(erodePx - 0.2, solidThresh, d);
      out[i] = Math.round(out[i] * (1 - t) + (sr / sw) * t);
      out[i + 1] = Math.round(out[i + 1] * (1 - t) + (sg / sw) * t);
      out[i + 2] = Math.round(out[i + 2] * (1 - t) + (sb / sw) * t);
    }
  }
  return out;
}

function sampleBilinear(buf, fx, fy) {
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const out = [0, 0, 0, 0];
  for (let dy = 0; dy <= 1; dy++) {
    const yy = clamp(y0 + dy, 0, H - 1);
    const wy = dy === 0 ? 1 - ty : ty;
    for (let dx = 0; dx <= 1; dx++) {
      const xx = clamp(x0 + dx, 0, W - 1);
      const wx = dx === 0 ? 1 - tx : tx;
      const w = wx * wy;
      const idx = (yy * W + xx) * 4;
      const a = buf[idx + 3] / 255;
      out[0] += buf[idx] * a * w;
      out[1] += buf[idx + 1] * a * w;
      out[2] += buf[idx + 2] * a * w;
      out[3] += a * w;
    }
  }
  if (out[3] > 0.001) {
    out[0] /= out[3];
    out[1] /= out[3];
    out[2] /= out[3];
  }
  out[3] *= 255;
  return out;
}

function transformBuf(src, cx, cy, sx, sy, dx, dy, rotDeg = 0) {
  const dst = createBuf();
  const rad = (-rotDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const rx = x - dx - cx;
      const ry = y - dy - cy;
      const ux = (rx * c - ry * s) / sx + cx;
      const uy = (rx * s + ry * c) / sy + cy;
      if (ux < 0 || ux >= W - 1 || uy < 0 || uy >= H - 1) continue;
      const [r, g, b, a] = sampleBilinear(src, ux, uy);
      if (a < 2) continue;
      const i = (y * W + x) * 4;
      dst[i] = clamp(Math.round(r), 0, 255);
      dst[i + 1] = clamp(Math.round(g), 0, 255);
      dst[i + 2] = clamp(Math.round(b), 0, 255);
      dst[i + 3] = clamp(Math.round(a), 0, 255);
    }
  }
  return dst;
}

function compositeOver(dst, src, opacity = 1) {
  for (let i = 0; i < W * H * 4; i += 4) {
    const sa = (src[i + 3] / 255) * opacity;
    if (sa <= 0.001) continue;
    const da = dst[i + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0.0001) continue;
    dst[i] = clamp(Math.round((src[i] * sa + dst[i] * da * (1 - sa)) / outA), 0, 255);
    dst[i + 1] = clamp(Math.round((src[i + 1] * sa + dst[i + 1] * da * (1 - sa)) / outA), 0, 255);
    dst[i + 2] = clamp(Math.round((src[i + 2] * sa + dst[i + 2] * da * (1 - sa)) / outA), 0, 255);
    dst[i + 3] = clamp(Math.round(outA * 255), 0, 255);
  }
}

function maskBuf(src, maskFn) {
  const dst = createBuf();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const sa = src[i + 3];
      if (sa === 0) continue;
      const m = clamp(maskFn(x, y, src[i], src[i + 1], src[i + 2], sa), 0, 1);
      if (m <= 0.002) continue;
      dst[i] = src[i];
      dst[i + 1] = src[i + 1];
      dst[i + 2] = src[i + 2];
      dst[i + 3] = Math.round(sa * m);
    }
  }
  return dst;
}

function paintLayer(x0, y0, x1, y1, fn) {
  const buf = createBuf();
  const minX = Math.max(0, Math.floor(x0));
  const maxX = Math.min(W - 1, Math.ceil(x1));
  const minY = Math.max(0, Math.floor(y0));
  const maxY = Math.min(H - 1, Math.ceil(y1));
  const offsets = [0.25, 0.75];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      let rr = 0, gg = 0, bb = 0, aa = 0;
      for (const oy of offsets) {
        for (const ox of offsets) {
          const res = fn(x + ox, y + oy);
          if (res && res[3] > 0) {
            const a = clamp(res[3], 0, 1);
            rr += res[0] * a;
            gg += res[1] * a;
            bb += res[2] * a;
            aa += a;
          }
        }
      }
      if (aa > 0.002) {
        const i = (y * W + x) * 4;
        buf[i] = clamp(Math.round(rr / aa), 0, 255);
        buf[i + 1] = clamp(Math.round(gg / aa), 0, 255);
        buf[i + 2] = clamp(Math.round(bb / aa), 0, 255);
        buf[i + 3] = clamp(Math.round((aa / 4) * 255), 0, 255);
      }
    }
  }
  return buf;
}

function distToQuadBezier(px, py, x0, y0, x1, y1, x2, y2, steps = 24) {
  let minD = 1e9;
  let bestT = 0;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    const bx = mt * mt * x0 + 2 * mt * t * x1 + t * t * x2;
    const by = mt * mt * y0 + 2 * mt * t * y1 + t * t * y2;
    const d = Math.hypot(px - bx, py - by);
    if (d < minD) {
      minD = d;
      bestT = t;
    }
  }
  return { d: minD, t: bestT };
}

/**
 * Tight-crop with PAD=8px + 4-pass transparent-pixel RGB dilation (ZERO dark outline fringes under WebGL LINEAR!)
 */
function saveCroppedPart(id, buf) {
  let minX = W, maxX = -1, minY = H, maxY = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (buf[(y * W + x) * 4 + 3] > 3) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    throw new Error(`Part ${id} is completely empty!`);
  }
  const bx = Math.max(0, minX - PAD);
  const by = Math.max(0, minY - PAD);
  const ex = Math.min(W - 1, maxX + PAD);
  const ey = Math.min(H - 1, maxY + PAD);
  const bw = ex - bx + 1;
  const bh = ey - by + 1;

  const png = new PNG({ width: bw, height: bh });
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const si = ((by + y) * W + (bx + x)) * 4;
      const di = (y * bw + x) * 4;
      png.data[di] = buf[si];
      png.data[di + 1] = buf[si + 1];
      png.data[di + 2] = buf[si + 2];
      png.data[di + 3] = buf[si + 3];
    }
  }

  // Dilate interior RGB into transparent neighbor pixels (4 passes)
  const rgbSrc = new Uint8ClampedArray(png.data);
  const hasColor = new Uint8Array(bw * bh);
  for (let p = 0; p < bw * bh; p++) {
    if (png.data[p * 4 + 3] > 10) hasColor[p] = 1;
  }
  for (let pass = 0; pass < 4; pass++) {
    const nextRgb = new Uint8ClampedArray(rgbSrc);
    const nextHas = new Uint8Array(hasColor);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const p = y * bw + x;
        if (hasColor[p]) continue;
        let sr = 0, sg = 0, sb = 0, cnt = 0;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = y + oy;
          if (ny < 0 || ny >= bh) continue;
          for (let ox = -1; ox <= 1; ox++) {
            const nx = x + ox;
            if (nx < 0 || nx >= bw) continue;
            const np = ny * bw + nx;
            if (hasColor[np]) {
              const ni = np * 4;
              sr += rgbSrc[ni];
              sg += rgbSrc[ni + 1];
              sb += rgbSrc[ni + 2];
              cnt++;
            }
          }
        }
        if (cnt > 0) {
          const i = p * 4;
          nextRgb[i] = Math.round(sr / cnt);
          nextRgb[i + 1] = Math.round(sg / cnt);
          nextRgb[i + 2] = Math.round(sb / cnt);
          nextHas[p] = 1;
        }
      }
    }
    rgbSrc.set(nextRgb);
    hasColor.set(nextHas);
  }
  for (let p = 0; p < bw * bh; p++) {
    if (png.data[p * 4 + 3] <= 10 && hasColor[p]) {
      const i = p * 4;
      png.data[i] = rgbSrc[i];
      png.data[i + 1] = rgbSrc[i + 1];
      png.data[i + 2] = rgbSrc[i + 2];
    }
  }

  const outFile = path.join(PARTS_DIR, `${id}.png`);
  fs.writeFileSync(outFile, PNG.sync.write(png));
  return { x: bx, y: by, w: bw, h: bh };
}

/**
 * 7-layer glossy plush teddy bear jelly eye kit anchored on Mengmeng's caramel eye patches
 */
function buildEyeLayers(side, cx, cy) {
  const isR = side === 'R';
  const rx = 15.8;
  const ry = 17.5;

  const sclera = paintLayer(cx - 24, cy - 26, cx + 24, cy + 26, (x, y) => {
    const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
    const a = 1 - smoothstep(0.9, 1.03, d);
    if (a <= 0) return null;
    const shade = clamp((y - cy) / (2 * ry) + 0.5, 0, 1);
    return [
      Math.round(218 + shade * 24),
      Math.round(202 + shade * 26),
      Math.round(188 + shade * 24),
      a,
    ];
  });

  const iris = paintLayer(cx - 24, cy - 26, cx + 24, cy + 26, (x, y) => {
    const nx = (x - cx) / (rx * 0.96);
    const ny = (y - cy) / (ry * 0.97);
    const d = Math.hypot(nx, ny);
    const a = 1 - smoothstep(0.9, 1.02, d);
    if (a <= 0) return null;
    const lowerGlow = smoothstep(0.1, 0.85, ny) * (1 - smoothstep(0.35, 0.92, d));
    const coreDark = 1 - smoothstep(0.0, 0.54, d);
    let r = 28 + lowerGlow * 58 - coreDark * 15;
    let g = 20 + lowerGlow * 36 - coreDark * 11;
    let b = 16 + lowerGlow * 18 - coreDark * 8;
    const rim = smoothstep(0.76, 0.96, d);
    r *= 1 - rim * 0.45;
    g *= 1 - rim * 0.45;
    b *= 1 - rim * 0.45;
    return [r, g, b, a];
  });

  const hlMain = paintLayer(cx - 20, cy - 22, cx + 20, cy + 22, (x, y) => {
    const d = Math.hypot((x - (cx - 4.2)) / 4.4, (y - (cy - 5.4)) / 4.0);
    const a = 1 - smoothstep(0.6, 1.05, d);
    return a > 0 ? [255, 253, 248, a * 0.96] : null;
  });

  const hlSub = paintLayer(cx - 20, cy - 22, cx + 20, cy + 22, (x, y) => {
    const d = Math.hypot((x - (cx + 4.4)) / 2.5, (y - (cy + 5.2)) / 2.2);
    const a = 1 - smoothstep(0.55, 1.05, d);
    return a > 0 ? [255, 238, 214, a * 0.62] : null;
  });

  const starry = paintLayer(cx - 20, cy - 22, cx + 20, cy + 22, (x, y) => {
    const dx = x - (cx + 0.5);
    const dy = y - (cy - 0.5);
    const star1 = Math.exp(-(Math.abs(dx) * 0.45 + Math.abs(dy) * 0.14)) * (1 - smoothstep(7.5, 11, Math.hypot(dx, dy)));
    const star2 = Math.exp(-(Math.abs(dy) * 0.45 + Math.abs(dx) * 0.14)) * (1 - smoothstep(7.5, 11, Math.hypot(dx, dy)));
    const core = 1 - smoothstep(1.4, 4.4, Math.hypot(dx, dy));
    const s2 = 1 - smoothstep(1.0, 2.6, Math.hypot(x - (cx - 4.8), y - (cy + 4.5)));
    const a = clamp(Math.max(star1, star2, core * 0.85, s2 * 0.72), 0, 1);
    return a > 0.03 ? [255, 249, 218, a] : null;
  });

  const lashesUpper = paintLayer(cx - 26, cy - 28, cx + 26, cy + 12, (x, y) => {
    const { d, t } = distToQuadBezier(
      x, y,
      cx - (isR ? 17 : 16), cy - 3,
      cx, cy - 20.5,
      cx + (isR ? 16 : 17), cy - 3
    );
    const taper = Math.sin(t * Math.PI);
    const thickness = 1.4 + taper * 2.2;
    const a = 1 - smoothstep(thickness * 0.4, thickness + 2.2, d);
    return a > 0 ? [62, 38, 22, a * 0.68] : null;
  });

  const lashesLower = paintLayer(cx - 22, cy - 4, cx + 22, cy + 26, (x, y) => {
    const { d, t } = distToQuadBezier(
      x, y,
      cx - 14, cy + 9,
      cx, cy + 19.5,
      cx + 14, cy + 9
    );
    const taper = Math.sin(t * Math.PI);
    const thickness = 1.0 + taper * 1.5;
    const a = 1 - smoothstep(thickness * 0.35, thickness + 1.8, d);
    return a > 0 ? [92, 58, 34, a * 0.5] : null;
  });

  const closed = paintLayer(cx - 26, cy - 20, cx + 26, cy + 20, (x, y) => {
    const { d, t } = distToQuadBezier(
      x, y,
      cx - 18, cy + 4,
      cx, cy - 12,
      cx + 18, cy + 4
    );
    const taper = Math.sin(t * Math.PI);
    const thickness = 1.8 + taper * 2.8;
    const a = 1 - smoothstep(thickness * 0.45, thickness + 1.4, d);
    return a > 0 ? [48, 30, 18, a * 0.94] : null;
  });

  return { sclera, iris, hlMain, hlSub, starry, lashesUpper, lashesLower, closed };
}

function buildMouthLayers(mx, my) {
  const cavity = paintLayer(mx - 42, my - 24, mx + 42, my + 48, (x, y) => {
    const nx = (x - mx) / 25;
    const ny = (y - (my + 8)) / 22;
    const topClip = smoothstep(-0.78, -0.45, ny);
    const d = Math.hypot(nx, ny * 0.92);
    const a = (1 - smoothstep(0.88, 1.02, d)) * topClip;
    if (a <= 0) return null;
    const depth = clamp((ny + 0.6) * 0.6, 0, 1);
    return [Math.round(112 - depth * 36), Math.round(34 - depth * 12), Math.round(44 - depth * 14), a];
  });

  const tongue = paintLayer(mx - 36, my - 8, mx + 36, my + 54, (x, y) => {
    const nx = (x - mx) / 17.5;
    const ny = (y - (my + 18)) / 18.5;
    const d = Math.hypot(nx, ny);
    const a = 1 - smoothstep(0.86, 1.02, d);
    if (a <= 0) return null;
    const groove = Math.exp(-Math.pow((x - mx) / 2.2, 2)) * smoothstep(-0.8, 0.2, ny) * (1 - smoothstep(0.2, 0.75, ny));
    const gloss = 1 - smoothstep(0.1, 0.6, Math.hypot((x - (mx - 5)) / 7, (y - (my + 14)) / 5));
    return [
      clamp(244 - groove * 26 + gloss * 10, 0, 255),
      clamp(126 - groove * 22 + gloss * 28, 0, 255),
      clamp(144 - groove * 18 + gloss * 24, 0, 255),
      a,
    ];
  });

  const teeth = paintLayer(mx - 30, my - 16, mx + 30, my + 16, (x, y) => {
    const nx = (x - mx) / 19;
    const ny = (y - (my - 3)) / 7.5;
    if (ny < -0.9 || ny > 1.05) return null;
    const fang = (Math.exp(-Math.pow((x - (mx - 10)) / 3.2, 2)) + Math.exp(-Math.pow((x - (mx + 10)) / 3.2, 2))) * 0.36;
    const bottomEdge = 0.58 + fang;
    const a = (1 - smoothstep(0.85, 1.02, Math.abs(nx))) * (1 - smoothstep(bottomEdge - 0.15, bottomEdge + 0.15, ny)) * smoothstep(-0.9, -0.5, ny);
    return a > 0 ? [255, 251, 242, a * 0.96] : null;
  });

  const lipOpen = paintLayer(mx - 42, my - 24, mx + 42, my + 48, (x, y) => {
    const nx = (x - mx) / 25.5;
    const ny = (y - (my + 8)) / 22.5;
    const d = Math.hypot(nx, ny * 0.92);
    const ring = (1 - smoothstep(0.0, 0.13, Math.abs(d - 0.95))) * smoothstep(-0.75, -0.45, ny);
    const topL = distToQuadBezier(x, y, mx - 24, my - 2, mx - 11, my + 3, mx, my - 4).d;
    const topR = distToQuadBezier(x, y, mx, my - 4, mx + 11, my + 3, mx + 24, my - 2).d;
    const topLine = 1 - smoothstep(1.1, 2.8, Math.min(topL, topR));
    const a = clamp(Math.max(ring * 0.82, topLine * 0.88), 0, 1);
    return a > 0.02 ? [68, 42, 26, a] : null;
  });

  const pout = paintLayer(mx - 24, my - 18, mx + 24, my + 28, (x, y) => {
    const d = Math.hypot((x - mx) / 11, (y - (my + 4)) / 12);
    const fill = 1 - smoothstep(0.82, 1.02, d);
    if (fill <= 0) return null;
    const rim = smoothstep(0.68, 0.94, d);
    return [Math.round(132 - rim * 44), Math.round(52 - rim * 12), Math.round(60 - rim * 18), fill * 0.95];
  });

  // Exact 1:1 recreation of Mengmeng's original stitched teddy bear smile seam at y=410..416
  const closed = paintLayer(mx - 54, my - 24, mx + 54, my + 20, (x, y) => {
    const stem = Math.abs(x - mx) < 3.5 && y >= my - 16 && y <= my - 1 ? Math.abs(x - mx) : 99;
    const leftArc = distToQuadBezier(x, y, mx, my - 1, mx - 19, my + 8.5, mx - 44, my - 6).d;
    const rightArc = distToQuadBezier(x, y, mx, my - 1, mx + 19, my + 8.5, mx + 44, my - 6).d;
    const d = Math.min(stem * 1.05, leftArc, rightArc);
    const a = 1 - smoothstep(0.95, 2.5, d);
    return a > 0 ? [54, 34, 20, a * 0.88] : null;
  });

  return { cavity, tongue, teeth, lipOpen, pout, closed };
}

function buildBrowLayer(side, cx, cy) {
  const isR = side === 'R';
  return paintLayer(cx - 28, cy - 20, cx + 28, cy + 20, (x, y) => {
    const { d, t } = distToQuadBezier(
      x, y,
      cx - (isR ? 15 : 13), cy + (isR ? 3 : -1),
      cx, cy - 5.5,
      cx + (isR ? 13 : 15), cy + (isR ? -1 : 3)
    );
    const taper = Math.sin(t * Math.PI);
    const thick = 1.6 + taper * 2.4;
    const a = 1 - smoothstep(thick * 0.35, thick + 3.2, d);
    return a > 0 ? [92, 66, 52, a * 0.62] : null;
  });
}

function buildBlushLayer(cx, cy) {
  return paintLayer(cx - 44, cy - 28, cx + 44, cy + 28, (x, y) => {
    const d = Math.hypot((x - cx) / 30, (y - cy) / 18);
    const a = Math.pow(1 - smoothstep(0.0, 1.0, d), 1.65) * 0.64;
    return a > 0.01 ? [244, 128, 146, a] : null;
  });
}

function buildNeckShadow(cx, cy) {
  return paintLayer(cx - 105, cy - 45, cx + 105, cy + 55, (x, y) => {
    const d = Math.hypot((x - cx) / 84, (y - cy) / 36);
    const a = Math.pow(1 - smoothstep(0.15, 1.0, d), 1.5) * 0.44;
    return a > 0.01 ? [54, 38, 30, a] : null;
  });
}

/**
 * Subtle soft cocoa-brown plush fluff tuft on Mengmeng's crown
 */
function buildCrownTuft(cx, cy) {
  return paintLayer(cx - 46, cy - 30, cx + 46, cy + 28, (x, y) => {
    const d1 = distToQuadBezier(x, y, cx - 10, cy + 14, cx - 10, cy - 4, cx + 1, cy - 14);
    const d2 = distToQuadBezier(x, y, cx + 5, cy + 14, cx + 12, cy - 2, cx + 18, cy - 9);
    const w1 = 10.5 * (1 - d1.t * 0.65);
    const w2 = 8.0 * (1 - d2.t * 0.65);
    const a1 = 1 - smoothstep(w1 * 0.45, w1 + 4.0, d1.d);
    const a2 = 1 - smoothstep(w2 * 0.45, w2 + 3.5, d2.d);
    const bottomBlend = 1 - smoothstep(cy + 3, cy + 18, y);
    const a = Math.max(a1, a2) * bottomBlend;
    if (a <= 0.01) return null;
    const grad = clamp((cy + 14 - y) / 30, 0, 1);
    const furNoise = ((Math.sin(x * 23.7 + y * 61.3) * 18231.5) % 1) * 14 - 7;
    return [
      clamp(Math.round(166 + grad * 16 + furNoise), 0, 255),
      clamp(Math.round(138 + grad * 14 + furNoise), 0, 255),
      clamp(Math.round(126 + grad * 14 + furNoise), 0, 255),
      a * 0.9,
    ];
  });
}

function inpaintNoseAndMouthSeamOnMuzzle(muzzleBuf, noseCx, noseCy, mouthCx, mouthCy) {
  const out = new Uint8ClampedArray(muzzleBuf);
  const rx = 46;
  const ry = 36;
  const ringSamples = [];
  for (let deg = 0; deg < 360; deg += 4) {
    const rad = (deg * Math.PI) / 180;
    const sx = Math.round(noseCx + Math.cos(rad) * (rx + 10));
    const sy = Math.round(noseCy + Math.sin(rad) * (ry + 10));
    const i = (sy * W + sx) * 4;
    if (muzzleBuf[i + 3] > 200) {
      ringSamples.push([muzzleBuf[i], muzzleBuf[i + 1], muzzleBuf[i + 2]]);
    }
  }
  let avgR = 148, avgG = 96, avgB = 62;
  if (ringSamples.length > 0) {
    avgR = Math.round(ringSamples.reduce((s, c) => s + c[0], 0) / ringSamples.length);
    avgG = Math.round(ringSamples.reduce((s, c) => s + c[1], 0) / ringSamples.length);
    avgB = Math.round(ringSamples.reduce((s, c) => s + c[2], 0) / ringSamples.length);
  }

  for (let y = Math.floor(noseCy - ry - 12); y <= Math.ceil(noseCy + ry + 12); y++) {
    for (let x = Math.floor(noseCx - rx - 12); x <= Math.ceil(noseCx + rx + 12); x++) {
      const i = (y * W + x) * 4;
      if (out[i + 3] < 20) continue;
      const d = Math.hypot((x - noseCx) / rx, (y - noseCy) / ry);
      const isDark = out[i] < 80 && out[i + 1] < 65 && out[i + 2] < 55;
      if (d < 1.15 || (d < 1.3 && isDark)) {
        const blend = isDark ? 1 : 1 - smoothstep(0.8, 1.15, d);
        const noise = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1) * 8 - 4;
        const shade = (1 - d * 0.06) * 1.02;
        out[i] = Math.round(out[i] * (1 - blend) + clamp(avgR * shade + noise, 0, 255) * blend);
        out[i + 1] = Math.round(out[i + 1] * (1 - blend) + clamp(avgG * shade + noise * 0.85, 0, 255) * blend);
        out[i + 2] = Math.round(out[i + 2] * (1 - blend) + clamp(avgB * shade + noise * 0.7, 0, 255) * blend);
      }
    }
  }

  // Smoothly heal the static dark mouth seam on muzzle_base so mouth_closed / open mouth never double-render!
  const snapshot = new Uint8ClampedArray(out);
  for (let y = mouthCy - 18; y <= mouthCy + 14; y++) {
    for (let x = mouthCx - 52; x <= mouthCx + 52; x++) {
      const i = (y * W + x) * 4;
      if (snapshot[i + 3] < 120) continue;
      const stem = Math.abs(x - mouthCx) < 5 && y >= mouthCy - 16 && y <= mouthCy + 1 ? Math.abs(x - mouthCx) : 99;
      const leftArc = distToQuadBezier(x, y, mouthCx, mouthCy - 1, mouthCx - 19, mouthCy + 8.5, mouthCx - 46, mouthCy - 6).d;
      const rightArc = distToQuadBezier(x, y, mouthCx, mouthCy - 1, mouthCx + 19, mouthCy + 8.5, mouthCx + 46, mouthCy - 6).d;
      const d = Math.min(stem, leftArc, rightArc);
      if (d < 7.5) {
        // Sample clean warm plush fur just above and below the seam at the same x
        const yUp = clamp(y - 9, 0, H - 1);
        const yDn = clamp(y + 9, 0, H - 1);
        const iUp = (yUp * W + x) * 4;
        const iDn = (yDn * W + x) * 4;
        let sr = avgR * 0.82, sg = avgG * 0.82, sb = avgB * 0.82;
        if (snapshot[iUp + 3] > 200 && snapshot[iDn + 3] > 200) {
          sr = snapshot[iUp] * 0.55 + snapshot[iDn] * 0.45;
          sg = snapshot[iUp + 1] * 0.55 + snapshot[iDn + 1] * 0.45;
          sb = snapshot[iUp + 2] * 0.55 + snapshot[iDn + 2] * 0.45;
        } else if (snapshot[iUp + 3] > 200) {
          sr = snapshot[iUp]; sg = snapshot[iUp + 1]; sb = snapshot[iUp + 2];
        }
        const blend = 1 - smoothstep(2.2, 7.5, d);
        out[i] = Math.round(out[i] * (1 - blend) + sr * blend);
        out[i + 1] = Math.round(out[i + 1] * (1 - blend) + sg * blend);
        out[i + 2] = Math.round(out[i + 2] * (1 - blend) + sb * blend);
      }
    }
  }
  return out;
}

function findDarkCentroid(buf, x0, y0, x1, y1) {
  let sx = 0, sy = 0, n = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * W + x) * 4;
      if (buf[i + 3] > 200 && buf[i] < 55 && buf[i + 1] < 50 && buf[i + 2] < 48) {
        sx += x; sy += y; n++;
      }
    }
  }
  return n ? [sx / n, sy / n] : [(x0 + x1) / 2, (y0 + y1) / 2];
}

async function main() {
  console.log('Extracting Mengmeng 44-part pixel-aligned Live2D rig...');
  const masterRaw = await loadRawRGBA('assets_raw/mengmeng/master_front.png');
  const headRaw = await loadRawRGBA('assets_raw/mengmeng/layer_head_clean.png');
  const bodyRaw = await loadRawRGBA('assets_raw/mengmeng/layer_body_clean.png');
  const earsRaw = await loadRawRGBA('assets_raw/mengmeng/layer_ears_locked.png');
  const armsTailRaw = await loadRawRGBA('assets_raw/mengmeng/layer_arms_tail.png');
  const muzzleRaw = await loadRawRGBA('assets_raw/mengmeng/layer_muzzle_locked.png');

  const masterAlpha = removeWhiteBg(masterRaw, 232, 1.5, 0.5);
  const headCleanFull = removeWhiteBg(headRaw, 230, 2.0, 0.8);
  const bodyClean = removeWhiteBg(bodyRaw, 228, 2.2, 0.7);
  const earsClean = removeWhiteBg(earsRaw, 230, 1.8, 0.6);
  const armsTailClean = removeWhiteBg(armsTailRaw, 230, 2.0, 0.6);
  const muzzleClean = removeWhiteBg(muzzleRaw, 230, 2.2, 3.6);

  // --- 1. Body Inner, Sky-Blue "LOVE" Hoodie Torso, Hood Collar, Beige Belly Patch, and Swinging White Drawstrings ---
  const bodyInner = new Uint8ClampedArray(bodyClean);

  const sweaterTorso = maskBuf(bodyClean, (x, y) => {
    const topRimY = 394 + Math.pow((x - 432) / 145, 2) * 20;
    const topFade = smoothstep(topRimY - 8, topRimY + 10, y);
    const hemY = 602 - Math.pow((x - 432) / 180, 2) * 6;
    const bottomFade = 1 - smoothstep(hemY - 12, hemY + 5, y);
    return topFade * bottomFade;
  });

  const hoodCollar = maskBuf(bodyClean, (x, y) => {
    const topRimY = 388 + Math.pow((x - 432) / 145, 2) * 20;
    const topFade = smoothstep(topRimY - 6, topRimY + 8, y);
    const lowerCurve = 468 + Math.cos(((x - 432) / 145) * Math.PI * 0.5) * 16;
    const bottomFade = 1 - smoothstep(lowerCurve - 16, lowerCurve + 8, y);
    return topFade * bottomFade;
  });

  // Soft beige plush belly patch below the cropped blue hoodie hem
  const bellyPatch = maskBuf(bodyClean, (x, y, r, g, b) => {
    if (y < 596 || y > 756 || x < 318 || x > 546) return 0;
    const d = Math.hypot((x - 432) / 106, (y - 660) / 86);
    if (d > 1.08) return 0;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const beigeScore = smoothstep(140, 178, lum);
    return beigeScore * smoothstep(596, 610, y) * (1 - smoothstep(0.88, 1.06, d));
  });

  // Extract the two white knotted drawstrings directly from master_front!
  // They hang in front of the blue hoodie (white pixels over saturated blue/colorful letters)
  const extractDrawstring = (xMin, xMax) =>
    maskBuf(masterAlpha, (x, y, r, g, b) => {
      if (x < xMin || x > xMax || y < 444 || y > 576) return 0;
      const minC = Math.min(r, g, b);
      const maxC = Math.max(r, g, b);
      const sat = maxC - minC;
      // White/cream cord + soft shadow on cord edges (high luminance, low saturation)
      const whiteCord = smoothstep(155, 200, minC) * (1 - smoothstep(26, 52, sat));
      return whiteCord;
    });

  const drawstringR = extractDrawstring(364, 402);
  const drawstringL = extractDrawstring(464, 502);

  // --- 2. Arms (Sky-blue short sleeves + stitched bear paws) & Fluffy Round Bear Tail ---
  // Strictly exclude the center bear tail island (x: 340..525, y: 690..880) so zero tail pixels ever bleed into arm_R / arm_L!
  const inTailBox = (x, y) => x >= 340 && x <= 525 && y >= 690 && y <= 880;
  const armRRaw = maskBuf(armsTailClean, (x, y) => (x < 415 && y >= 420 && y <= 870 && !inTailBox(x, y) ? 1 : 0));
  const armLRaw = maskBuf(armsTailClean, (x, y) => (x > 445 && y >= 420 && y <= 870 && !inTailBox(x, y) ? 1 : 0));
  const armR = transformBuf(armRRaw, 247, 646, 1.0, 1.0, 6, 0);
  const armL = transformBuf(armLRaw, 615, 646, 1.0, 1.0, -6, 0);

  const tailExtracted = maskBuf(armsTailClean, (x, y) => (inTailBox(x, y) ? 1 : 0));
  // Cute small short round teddy bear tail peeking gently behind right hip
  const tailBack = transformBuf(tailExtracted, 431, 783, 0.46, 0.46, 152, -16);

  // --- 3. Round Brown Bear Ears (R & L) ---
  const earRRaw = maskBuf(earsClean, (x, y) => (x < 432 && y < 340 ? 1 : 0));
  const earLRaw = maskBuf(earsClean, (x, y) => (x >= 432 && y < 340 ? 1 : 0));
  const earR = transformBuf(earRRaw, 327, 198, 1.02, 1.02, 2, 2);
  const earL = transformBuf(earLRaw, 539, 198, 1.02, 1.02, -2, 2);

  // --- 4. Featureless Tousled Cocoa-Brown Plush Bear Head Base (face_base) ---
  // Blend original crisp crown/cheek fur texture onto headCleanFull (avoiding eye patches & muzzle)
  const faceBase = new Uint8ClampedArray(headCleanFull);
  const eyeRCx = 365, eyeRCy = 286;
  const eyeLCx = 496, eyeLCy = 283;
  for (let y = 128; y < 448; y++) {
    for (let x = 264; x < 598; x++) {
      const i = (y * W + x) * 4;
      if (faceBase[i + 3] < 40 || masterAlpha[i + 3] < 200) continue;
      const dPatchR = Math.hypot((x - (eyeRCx - 2)) / 42, (y - (eyeRCy - 2)) / 44);
      const dPatchL = Math.hypot((x - (eyeLCx + 2)) / 42, (y - (eyeLCy - 2)) / 44);
      const dMuzzle = Math.hypot((x - 432) / 102, (y - 366) / 86);
      const dEdge = Math.hypot((x - 431) / 154, (y - 291) / 152);
      if (dPatchR < 1.0 || dPatchL < 1.0 || dMuzzle < 1.0 || dEdge > 0.96) continue;
      const keepOrig =
        smoothstep(1.0, 1.38, dPatchR) *
        smoothstep(1.0, 1.38, dPatchL) *
        smoothstep(1.0, 1.25, dMuzzle) *
        (1 - smoothstep(0.84, 0.96, dEdge)) *
        0.78;
      if (keepOrig > 0.01) {
        faceBase[i] = Math.round(faceBase[i] * (1 - keepOrig) + masterAlpha[i] * keepOrig);
        faceBase[i + 1] = Math.round(faceBase[i + 1] * (1 - keepOrig) + masterAlpha[i + 1] * keepOrig);
        faceBase[i + 2] = Math.round(faceBase[i + 2] * (1 - keepOrig) + masterAlpha[i + 2] * keepOrig);
      }
    }
  }

  // --- 5. Caramel-Brown Signature Bear Eye Patches (extracted cleanly from master_front, eye center filled with caramel patch tone!) ---
  const extractEyePatch = (cx, cy) => {
    // Sample caramel patch color around the eye ring
    let sr = 0, sg = 0, sb = 0, sn = 0;
    for (let deg = 0; deg < 360; deg += 10) {
      const rad = (deg * Math.PI) / 180;
      const sx = Math.round(cx + Math.cos(rad) * 24);
      const sy = Math.round(cy + Math.sin(rad) * 24);
      const idx = (sy * W + sx) * 4;
      if (masterAlpha[idx] > 100 && masterAlpha[idx] - masterAlpha[idx + 2] > 30) {
        sr += masterAlpha[idx]; sg += masterAlpha[idx + 1]; sb += masterAlpha[idx + 2]; sn++;
      }
    }
    const patchR = sn ? Math.round(sr / sn) : 148;
    const patchG = sn ? Math.round(sg / sn) : 92;
    const patchB = sn ? Math.round(sb / sn) : 52;

    const patch = maskBuf(masterAlpha, (x, y, r, g, b) => {
      const d = Math.hypot((x - cx) / 34, (y - (cy - 3)) / 38);
      if (d > 1.12) return 0;
      const warmBrown = smoothstep(22, 46, r - b);
      const core = 1 - smoothstep(0.55, 0.85, d);
      return clamp(Math.max(warmBrown, core), 0, 1) * (1 - smoothstep(0.88, 1.12, d));
    });
    // Fill dark eye center smoothly with caramel patch color so blinking/looking never shows a black hole behind the eye!
    for (let y = Math.floor(cy - 24); y <= Math.ceil(cy + 24); y++) {
      for (let x = Math.floor(cx - 24); x <= Math.ceil(cx + 24); x++) {
        const d = Math.hypot((x - cx) / 19, (y - cy) / 21);
        if (d < 1.15) {
          const i = (y * W + x) * 4;
          const bld = 1 - smoothstep(0.72, 1.15, d);
          const n = ((Math.sin(x * 17.3 + y * 43.1) * 9123.4) % 1) * 6 - 3;
          patch[i] = Math.round(patch[i] * (1 - bld) + clamp(patchR + n, 0, 255) * bld);
          patch[i + 1] = Math.round(patch[i + 1] * (1 - bld) + clamp(patchG + n * 0.8, 0, 255) * bld);
          patch[i + 2] = Math.round(patch[i + 2] * (1 - bld) + clamp(patchB + n * 0.6, 0, 255) * bld);
          patch[i + 3] = Math.max(patch[i + 3], Math.round(bld * 255));
        }
      }
    }
    return patch;
  };
  const eyePatchR = extractEyePatch(eyeRCx, eyeRCy);
  const eyePatchL = extractEyePatch(eyeLCx, eyeLCy);

  // --- 6. Muzzle & Independent Oval Matte-Black Bear Nose ---
  const [muzNoseX, muzNoseY] = findDarkCentroid(muzzleClean, 370, 315, 495, 405);
  const muzzleAligned = transformBuf(muzzleClean, muzNoseX, muzNoseY, 0.99, 0.99, 434 - muzNoseX, 359 - muzNoseY);

  const nose = maskBuf(muzzleAligned, (x, y, r, g, b) => {
    const d = Math.hypot((x - 434) / 46, (y - 359) / 34);
    if (d > 1.12) return 0;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return (1 - smoothstep(52, 108, lum)) * (1 - smoothstep(0.92, 1.12, d));
  });
  const mouthCx = 433;
  const mouthCy = 412;
  const muzzleBase = inpaintNoseAndMouthSeamOnMuzzle(muzzleAligned, 434, 359, mouthCx, mouthCy);

  // --- 7. Eyes, Brows, Blush, Mouth, Shadows (NO crown hair tuft on bear!) ---
  const eyeR = buildEyeLayers('R', eyeRCx, eyeRCy);
  const eyeL = buildEyeLayers('L', eyeLCx, eyeLCy);
  const browR = buildBrowLayer('R', eyeRCx - 4, eyeRCy - 44);
  const browL = buildBrowLayer('L', eyeLCx + 4, eyeLCy - 44);
  const blushR = buildBlushLayer(322, 344);
  const blushL = buildBlushLayer(542, 342);
  const mouth = buildMouthLayers(mouthCx, mouthCy);
  const neckShadow = buildNeckShadow(432, 444);

  // Clean up any stale crown_tuft.png from earlier runs
  const staleTuft = path.join(PARTS_DIR, 'crown_tuft.png');
  if (fs.existsSync(staleTuft)) fs.unlinkSync(staleTuft);

  const partSpecs = [
    { id: 'tail_back', label: '毛绒圆熊尾', group: 'accessory', buf: tailBack, pivot: [565 / W, 768 / H], cols: 8, rows: 8, role: 'tail' },
    { id: 'arm_R', label: '右熊臂与肉垫', group: 'body', buf: armR, pivot: [298 / W, 488 / H], cols: 10, rows: 14, role: 'arm_R' },
    { id: 'arm_L', label: '左熊臂与肉垫', group: 'body', buf: armL, pivot: [566 / W, 488 / H], cols: 10, rows: 14, role: 'arm_L' },
    { id: 'body_inner', label: '躯干脖颈与双腿', group: 'body', buf: bodyInner, pivot: [432 / W, 748 / H], cols: 16, rows: 36, stencilWrite: 4, role: 'body_inner' },
    { id: 'neck_shadow', label: '下巴颈部投影', group: 'body', buf: neckShadow, pivot: [432 / W, 444 / H], cols: 6, rows: 4, stencilTest: 4, role: 'neck_shadow' },
    { id: 'belly_patch', label: '浅米毛绒肚皮', group: 'body', buf: bellyPatch, pivot: [432 / W, 662 / H], cols: 10, rows: 10, role: 'belly_patch' },
    { id: 'sweater_torso', label: '蓝色LOVE帽衫', group: 'body', buf: sweaterTorso, pivot: [432 / W, 512 / H], cols: 14, rows: 12, role: 'sweater' },
    { id: 'hood_collar', label: '卫衣连帽领口', group: 'body', buf: hoodCollar, pivot: [432 / W, 428 / H], cols: 12, rows: 6, role: 'hood_collar' },
    { id: 'drawstring_R', label: '右白色打结抽绳', group: 'accessory', buf: drawstringR, pivot: [383 / W, 452 / H], cols: 4, rows: 10, role: 'drawstring_R' },
    { id: 'drawstring_L', label: '左白色打结抽绳', group: 'accessory', buf: drawstringL, pivot: [480 / W, 452 / H], cols: 4, rows: 10, role: 'drawstring_L' },

    // Upright round bear ears (pivot near bottom inner root!)
    { id: 'ear_R', label: '右圆毛绒熊耳', group: 'head', buf: earR, pivot: [345 / W, 240 / H], cols: 8, rows: 8, role: 'ear_R' },
    { id: 'ear_L', label: '左圆毛绒熊耳', group: 'head', buf: earL, pivot: [520 / W, 240 / H], cols: 8, rows: 8, role: 'ear_L' },
    { id: 'face_base', label: '可可毛绒熊头', group: 'head', buf: faceBase, pivot: [432 / W, 294 / H], cols: 14, rows: 14, stencilWrite: 5, role: 'face_base' },
    { id: 'blush_R', label: '右粉嫩腮红', group: 'face', buf: blushR, pivot: [322 / W, 344 / H], cols: 4, rows: 4, role: 'blush_R' },
    { id: 'blush_L', label: '左粉嫩腮红', group: 'face', buf: blushL, pivot: [542 / W, 342 / H], cols: 4, rows: 4, role: 'blush_L' },
    { id: 'eye_patch_R', label: '右焦糖色眼眶', group: 'face', buf: eyePatchR, pivot: [eyeRCx / W, eyeRCy / H], cols: 6, rows: 6, role: 'eye_patch_R' },
    { id: 'eye_patch_L', label: '左焦糖色眼眶', group: 'face', buf: eyePatchL, pivot: [eyeLCx / W, eyeLCy / H], cols: 6, rows: 6, role: 'eye_patch_L' },

    { id: 'eye_R_sclera', label: '右眼白蒙版', group: 'face', buf: eyeR.sclera, pivot: [eyeRCx / W, eyeRCy / H], cols: 8, rows: 4, stencilWrite: 1, role: 'eye_R_sclera' },
    { id: 'eye_L_sclera', label: '左眼白蒙版', group: 'face', buf: eyeL.sclera, pivot: [eyeLCx / W, eyeLCy / H], cols: 8, rows: 4, stencilWrite: 2, role: 'eye_L_sclera' },
    { id: 'eye_R_iris', label: '右黑亮圆眼', group: 'face', buf: eyeR.iris, pivot: [eyeRCx / W, eyeRCy / H], cols: 6, rows: 6, stencilTest: 1, role: 'eye_R_iris' },
    { id: 'eye_L_iris', label: '左黑亮圆眼', group: 'face', buf: eyeL.iris, pivot: [eyeLCx / W, eyeLCy / H], cols: 6, rows: 6, stencilTest: 2, role: 'eye_L_iris' },
    { id: 'eye_R_highlight_sub', label: '右眼副高光', group: 'face', buf: eyeR.hlSub, pivot: [eyeRCx / W, eyeRCy / H], cols: 4, rows: 4, stencilTest: 1, role: 'eye_R_hl_sub' },
    { id: 'eye_L_highlight_sub', label: '左眼副高光', group: 'face', buf: eyeL.hlSub, pivot: [eyeLCx / W, eyeLCy / H], cols: 4, rows: 4, stencilTest: 2, role: 'eye_L_hl_sub' },
    { id: 'eye_R_highlight_main', label: '右眼主高光', group: 'face', buf: eyeR.hlMain, pivot: [eyeRCx / W, eyeRCy / H], cols: 4, rows: 4, stencilTest: 1, role: 'eye_R_hl_main' },
    { id: 'eye_L_highlight_main', label: '左眼主高光', group: 'face', buf: eyeL.hlMain, pivot: [eyeLCx / W, eyeLCy / H], cols: 4, rows: 4, stencilTest: 2, role: 'eye_L_hl_main' },
    { id: 'eye_R_starry', label: '右星星眼高光', group: 'face', buf: eyeR.starry, pivot: [eyeRCx / W, eyeRCy / H], cols: 4, rows: 4, stencilTest: 1, role: 'eye_R_starry' },
    { id: 'eye_L_starry', label: '左星星眼高光', group: 'face', buf: eyeL.starry, pivot: [eyeLCx / W, eyeLCy / H], cols: 4, rows: 4, stencilTest: 2, role: 'eye_L_starry' },
    { id: 'eye_R_lashes_lower', label: '右下眼睑线', group: 'face', buf: eyeR.lashesLower, pivot: [eyeRCx / W, (eyeRCy + 14) / H], cols: 6, rows: 2, role: 'eye_R_lower' },
    { id: 'eye_L_lashes_lower', label: '左下眼睑线', group: 'face', buf: eyeL.lashesLower, pivot: [eyeLCx / W, (eyeLCy + 14) / H], cols: 6, rows: 2, role: 'eye_L_lower' },
    { id: 'eye_R_lashes_upper', label: '右上眼睑线', group: 'face', buf: eyeR.lashesUpper, pivot: [eyeRCx / W, (eyeRCy - 14) / H], cols: 8, rows: 4, role: 'eye_R_upper' },
    { id: 'eye_L_lashes_upper', label: '左上眼睑线', group: 'face', buf: eyeL.lashesUpper, pivot: [eyeLCx / W, (eyeLCy - 14) / H], cols: 8, rows: 4, role: 'eye_L_upper' },
    { id: 'eye_R_closed', label: '右微笑闭眼线', group: 'face', buf: eyeR.closed, pivot: [eyeRCx / W, eyeRCy / H], cols: 8, rows: 4, role: 'eye_R_closed' },
    { id: 'eye_L_closed', label: '左微笑闭眼线', group: 'face', buf: eyeL.closed, pivot: [eyeLCx / W, eyeLCy / H], cols: 8, rows: 4, role: 'eye_L_closed' },
    { id: 'brow_R', label: '右毛绒眉', group: 'face', buf: browR, pivot: [(eyeRCx - 4) / W, (eyeRCy - 44) / H], cols: 8, rows: 2, role: 'brow_R' },
    { id: 'brow_L', label: '左毛绒眉', group: 'face', buf: browL, pivot: [(eyeLCx + 4) / W, (eyeLCy - 44) / H], cols: 8, rows: 2, role: 'brow_L' },

    { id: 'muzzle_base', label: '棕色立体吻部', group: 'face', buf: muzzleBase, pivot: [433 / W, 366 / H], cols: 10, rows: 10, role: 'muzzle' },
    { id: 'mouth_cavity', label: '口腔蒙版', group: 'face', buf: mouth.cavity, pivot: [mouthCx / W, (mouthCy + 2) / H], cols: 8, rows: 6, stencilWrite: 3, role: 'mouth_cavity' },
    { id: 'mouth_tongue', label: '粉嫩小熊舌头', group: 'face', buf: mouth.tongue, pivot: [mouthCx / W, (mouthCy + 16) / H], cols: 6, rows: 4, stencilTest: 3, role: 'mouth_tongue' },
    { id: 'mouth_teeth', label: '奶白小乳牙', group: 'face', buf: mouth.teeth, pivot: [mouthCx / W, (mouthCy - 4) / H], cols: 6, rows: 2, stencilTest: 3, role: 'mouth_teeth' },
    { id: 'mouth_lip_open', label: '张嘴唇廓', group: 'face', buf: mouth.lipOpen, pivot: [mouthCx / W, (mouthCy + 2) / H], cols: 8, rows: 6, role: 'mouth_lip_open' },
    { id: 'mouth_pout', label: '嘟嘴口型', group: 'face', buf: mouth.pout, pivot: [mouthCx / W, (mouthCy + 4) / H], cols: 6, rows: 4, role: 'mouth_pout' },
    { id: 'mouth_closed', label: '闭嘴微笑线', group: 'face', buf: mouth.closed, pivot: [mouthCx / W, mouthCy / H], cols: 8, rows: 4, role: 'mouth_closed' },
    { id: 'nose', label: '黑绒椭圆鼻头', group: 'face', buf: nose, pivot: [434 / W, 359 / H], cols: 4, rows: 4, role: 'nose' },
  ];

  const hiddenInNeutral = new Set([
    'eye_R_closed', 'eye_L_closed', 'eye_R_starry', 'eye_L_starry',
    'mouth_cavity', 'mouth_tongue', 'mouth_teeth', 'mouth_lip_open', 'mouth_pout',
    'blush_R', 'blush_L',
  ]);

  const composite = createBuf();
  for (let i = 0; i < W * H * 4; i += 4) {
    composite[i] = 246;
    composite[i + 1] = 247;
    composite[i + 2] = 250;
    composite[i + 3] = 255;
  }

  const rigParts = [];
  for (let idx = 0; idx < partSpecs.length; idx++) {
    const p = partSpecs[idx];
    const bounds = saveCroppedPart(p.id, p.buf);
    rigParts.push({
      id: p.id,
      label: p.label,
      group: p.group,
      src: `./models/mengmeng/parts/${p.id}.png`,
      zIndex: idx,
      bounds,
      pivot: [Number(p.pivot[0].toFixed(4)), Number(p.pivot[1].toFixed(4))],
      meshCols: p.cols,
      meshRows: p.rows,
      ...(p.stencilWrite ? { stencilWrite: p.stencilWrite } : {}),
      ...(p.stencilTest ? { stencilTest: p.stencilTest } : {}),
      role: p.role,
    });
    if (!hiddenInNeutral.has(p.id)) {
      compositeOver(composite, p.buf, p.id === 'mouth_closed' ? 0.85 : 1);
    }
  }

  const manifest = {
    version: '1.0.0',
    name: '萌萌',
    canvasWidth: W,
    canvasHeight: H,
    anchors: {
      canvasW: W,
      canvasH: H,
      neckPivot: [432, 454],
      headPivot: [432, 344],
      bodyPivot: [432, 855],
      eyeR: [eyeRCx, eyeRCy],
      eyeL: [eyeLCx, eyeLCy],
      nose: [434, 359],
      mouth: [mouthCx, mouthCy],
      muzzle: [433, 366],
      earR: [345, 240],
      earL: [520, 240],
      shoulderR: [298, 488],
      shoulderL: [566, 488],
      tailPivot: [565, 768],
      duckCenter: [432, 520],
    },
    parts: rigParts,
  };

  fs.writeFileSync(RIG_OUT, JSON.stringify(manifest, null, 2));
  const compPng = new PNG({ width: W, height: H });
  compPng.data.set(composite);
  fs.writeFileSync(SANITY_OUT, PNG.sync.write(compPng));
  console.log(`Extracted ${rigParts.length} Mengmeng parts to ${PARTS_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
