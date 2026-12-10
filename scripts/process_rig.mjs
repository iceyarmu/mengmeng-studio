import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { PNG } from 'pngjs';

const W = 864;
const H = 1152;
const PAD = 8;
const PARTS_DIR = path.resolve('public/model/parts');
const RIG_OUT = path.resolve('public/model/rig.json');
const SANITY_OUT = path.resolve('assets_raw/sanity_composite.png');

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
 * High-precision white background removal with:
 * 1. Flood-fill exterior matte detection
 * 2. Distance-field rim de-fringing + slight alpha erosion (kills 1-2px JPEG white halo completely)
 * 3. Interior color bleeding outward into semi-transparent boundary pixels so WebGL linear filtering never shows white seams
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

  // Compute exact 8-connected Chamfer distance from exterior background up to maxDist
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

  // Apply crisp white-halo removal + soft plush edge alpha
  for (let p = 0; p < W * H; p++) {
    const d = dist[p];
    if (d === 0) continue;
    const i = p * 4;
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);

    // Distance feathering (kills JPEG edge halo completely)
    let a = smoothstep(erodePx - 0.5, erodePx + 1.8 + extraSoftFeather, d);

    // Also suppress bright desaturated fringe pixels near the edge
    if (d <= erodePx + 3.5 && lum > 205 && sat < 58) {
      const whiteFactor = clamp((lum - 205) / 50, 0, 1);
      a *= 1 - whiteFactor * 0.85 * (1 - smoothstep(erodePx, erodePx + 3.5, d));
    }

    if (a < 0.015) {
      out[i + 3] = 0;
    } else {
      out[i + 3] = clamp(Math.round(a * 255), 0, 255);
    }
  }

  // Color bleed from solid interior (dist >= erodePx + 2.5) outward into edge pixels
  // so semi-transparent rim pixels carry pure warm fur / yellow knit RGB instead of white matte!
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

  // Dilate interior RGB outward into transparent pixels (3 passes) so WebGL LINEAR filtering
  // NEVER blends against black (0,0,0,0) and NEVER produces dark 1px outline fringes!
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
 * 7-layer plush button jelly eye kit tailored to match the adorable round glossy dark eyes of master_front
 * - Sclera & Iris are closely matched so at neutral gaze it looks like the iconic plush black bead eyes,
 *   while glancing sideways reveals a subtle warm ivory edge clipped cleanly by hardware Stencil!
 */
function buildEyeLayers(side, cx, cy) {
  const isR = side === 'R';
  const rx = 16.5;
  const ry = 19.5;

  // 1. Sclera (warm cream-ivory socket base — Hardware Stencil Mask)
  const sclera = paintLayer(cx - 26, cy - 28, cx + 26, cy + 28, (x, y) => {
    const nx = (x - cx) / rx;
    const ny = (y - cy) / ry;
    const d = Math.hypot(nx, ny);
    const a = 1 - smoothstep(0.9, 1.03, d);
    if (a <= 0) return null;
    const shade = clamp((ny + 1) * 0.5, 0, 1);
    return [
      Math.round(212 + shade * 24),
      Math.round(196 + shade * 26),
      Math.round(176 + shade * 26),
      a,
    ];
  });

  // 2. Iris (deep glossy obsidian-espresso plush bead matching master_front)
  const iris = paintLayer(cx - 26, cy - 28, cx + 26, cy + 28, (x, y) => {
    const nx = (x - cx) / (rx * 0.96);
    const ny = (y - cy) / (ry * 0.97);
    const d = Math.hypot(nx, ny);
    const a = 1 - smoothstep(0.9, 1.02, d);
    if (a <= 0) return null;
    const lowerGlow = smoothstep(0.1, 0.85, ny) * (1 - smoothstep(0.35, 0.92, d));
    const coreDark = 1 - smoothstep(0.0, 0.55, d);
    let r = 30 + lowerGlow * 54 - coreDark * 16;
    let g = 21 + lowerGlow * 34 - coreDark * 12;
    let b = 16 + lowerGlow * 16 - coreDark * 8;
    const rim = smoothstep(0.75, 0.96, d);
    r *= 1 - rim * 0.45;
    g *= 1 - rim * 0.45;
    b *= 1 - rim * 0.45;
    return [r, g, b, a];
  });

  // 3. Main crisp white pearl highlight (upper-left, matching original bead reflection)
  const hlMainX = cx - 4.4;
  const hlMainY = cy - 6.2;
  const hlMain = paintLayer(cx - 22, cy - 24, cx + 22, cy + 24, (x, y) => {
    const d = Math.hypot((x - hlMainX) / 4.8, (y - hlMainY) / 4.4);
    const a = 1 - smoothstep(0.62, 1.05, d);
    return a > 0 ? [255, 253, 248, a * 0.96] : null;
  });

  // 4. Soft lower amber-cream secondary bounce highlight
  const hlSubX = cx + 4.8;
  const hlSubY = cy + 6.0;
  const hlSub = paintLayer(cx - 22, cy - 24, cx + 22, cy + 24, (x, y) => {
    const d = Math.hypot((x - hlSubX) / 2.7, (y - hlSubY) / 2.3);
    const a = 1 - smoothstep(0.55, 1.05, d);
    return a > 0 ? [255, 240, 212, a * 0.62] : null;
  });

  // 5. Starry sparkle overlay
  const starry = paintLayer(cx - 22, cy - 24, cx + 22, cy + 24, (x, y) => {
    const dx = x - (cx + 0.5);
    const dy = y - (cy - 0.5);
    const star1 = Math.exp(-(Math.abs(dx) * 0.45 + Math.abs(dy) * 0.14)) * (1 - smoothstep(8, 12, Math.hypot(dx, dy)));
    const star2 = Math.exp(-(Math.abs(dy) * 0.45 + Math.abs(dx) * 0.14)) * (1 - smoothstep(8, 12, Math.hypot(dx, dy)));
    const core = 1 - smoothstep(1.5, 4.8, Math.hypot(dx, dy));
    const s2 = 1 - smoothstep(1.0, 2.8, Math.hypot(x - (cx - 5.2), y - (cy + 5.0)));
    const a = clamp(Math.max(star1, star2, core * 0.85, s2 * 0.72), 0, 1);
    return a > 0.03 ? [255, 249, 214, a] : null;
  });

  // 6. Upper eyelid soft plush shadow rim (blends naturally into golden fur)
  const lashesUpper = paintLayer(cx - 28, cy - 30, cx + 28, cy + 12, (x, y) => {
    const { d, t } = distToQuadBezier(
      x, y,
      cx - (isR ? 18 : 17), cy - 3,
      cx, cy - 22.5,
      cx + (isR ? 17 : 18), cy - 3
    );
    const taper = Math.sin(t * Math.PI);
    const thickness = 1.4 + taper * 2.4;
    const a = 1 - smoothstep(thickness * 0.4, thickness + 2.4, d);
    return a > 0 ? [96, 66, 38, a * 0.62] : null;
  });

  // 7. Lower eyelid plush crease
  const lashesLower = paintLayer(cx - 24, cy - 4, cx + 24, cy + 28, (x, y) => {
    const { d, t } = distToQuadBezier(
      x, y,
      cx - 15, cy + 10,
      cx, cy + 21.5,
      cx + 15, cy + 10
    );
    const taper = Math.sin(t * Math.PI);
    const thickness = 1.0 + taper * 1.6;
    const a = 1 - smoothstep(thickness * 0.35, thickness + 2.0, d);
    return a > 0 ? [146, 108, 66, a * 0.45] : null;
  });

  // 8. Closed happy smiling arc (cross-faded when blinking / happy smile)
  const closed = paintLayer(cx - 28, cy - 22, cx + 28, cy + 22, (x, y) => {
    const { d, t } = distToQuadBezier(
      x, y,
      cx - 19, cy + 5,
      cx, cy - 13,
      cx + 19, cy + 5
    );
    const taper = Math.sin(t * Math.PI);
    const thickness = 1.8 + taper * 3.0;
    const a = 1 - smoothstep(thickness * 0.45, thickness + 1.5, d);
    return a > 0 ? [62, 42, 26, a * 0.94] : null;
  });

  return { sclera, iris, hlMain, hlSub, starry, lashesUpper, lashesLower, closed };
}

function buildMouthLayers(mx, my) {
  const cavity = paintLayer(mx - 42, my - 26, mx + 42, my + 48, (x, y) => {
    const nx = (x - mx) / 25;
    const ny = (y - (my + 8)) / 23;
    const topClip = smoothstep(-0.78, -0.45, ny);
    const d = Math.hypot(nx, ny * 0.92);
    const a = (1 - smoothstep(0.88, 1.02, d)) * topClip;
    if (a <= 0) return null;
    const depth = clamp((ny + 0.6) * 0.6, 0, 1);
    return [
      Math.round(118 - depth * 36),
      Math.round(38 - depth * 14),
      Math.round(48 - depth * 14),
      a,
    ];
  });

  const tongue = paintLayer(mx - 36, my - 10, mx + 36, my + 56, (x, y) => {
    const nx = (x - mx) / 17.5;
    const ny = (y - (my + 19)) / 19.5;
    const d = Math.hypot(nx, ny);
    const a = 1 - smoothstep(0.86, 1.02, d);
    if (a <= 0) return null;
    const groove = Math.exp(-Math.pow((x - mx) / 2.2, 2)) * smoothstep(-0.8, 0.2, ny) * (1 - smoothstep(0.2, 0.75, ny));
    const gloss = 1 - smoothstep(0.1, 0.6, Math.hypot((x - (mx - 5)) / 7, (y - (my + 15)) / 5));
    return [
      clamp(244 - groove * 28 + gloss * 10, 0, 255),
      clamp(128 - groove * 24 + gloss * 28, 0, 255),
      clamp(144 - groove * 20 + gloss * 24, 0, 255),
      a,
    ];
  });

  const teeth = paintLayer(mx - 32, my - 16, mx + 32, my + 16, (x, y) => {
    const nx = (x - mx) / 20;
    const ny = (y - (my - 3)) / 8;
    if (ny < -0.9 || ny > 1.05) return null;
    const fang = (Math.exp(-Math.pow((x - (mx - 11)) / 3.4, 2)) + Math.exp(-Math.pow((x - (mx + 11)) / 3.4, 2))) * 0.42;
    const bottomEdge = 0.6 + fang;
    const a = (1 - smoothstep(0.85, 1.02, Math.abs(nx))) * (1 - smoothstep(bottomEdge - 0.15, bottomEdge + 0.15, ny)) * smoothstep(-0.9, -0.5, ny);
    return a > 0 ? [255, 251, 242, a * 0.96] : null;
  });

  const lipOpen = paintLayer(mx - 42, my - 26, mx + 42, my + 48, (x, y) => {
    const nx = (x - mx) / 25.5;
    const ny = (y - (my + 8)) / 23.5;
    const d = Math.hypot(nx, ny * 0.92);
    const ring = (1 - smoothstep(0.0, 0.13, Math.abs(d - 0.95))) * smoothstep(-0.75, -0.45, ny);
    const topL = distToQuadBezier(x, y, mx - 24, my - 2, mx - 11, my + 3, mx, my - 4).d;
    const topR = distToQuadBezier(x, y, mx, my - 4, mx + 11, my + 3, mx + 24, my - 2).d;
    const topLine = 1 - smoothstep(1.1, 2.8, Math.min(topL, topR));
    const a = clamp(Math.max(ring * 0.8, topLine * 0.88), 0, 1);
    return a > 0.02 ? [98, 66, 42, a] : null;
  });

  const pout = paintLayer(mx - 24, my - 18, mx + 24, my + 28, (x, y) => {
    const nx = (x - mx) / 11;
    const ny = (y - (my + 4)) / 12;
    const d = Math.hypot(nx, ny);
    const fill = 1 - smoothstep(0.82, 1.02, d);
    if (fill <= 0) return null;
    const rim = smoothstep(0.68, 0.94, d);
    return [Math.round(138 - rim * 44), Math.round(58 - rim * 12), Math.round(64 - rim * 18), fill * 0.95];
  });

  const closed = paintLayer(mx - 34, my - 20, mx + 34, my + 22, (x, y) => {
    const stem = Math.abs(x - mx) < 3.5 && y >= my - 12 && y <= my - 1 ? Math.abs(x - mx) : 99;
    const leftArc = distToQuadBezier(x, y, mx, my - 2, mx - 10, my + 8.5, mx - 21, my + 1).d;
    const rightArc = distToQuadBezier(x, y, mx, my - 2, mx + 10, my + 8.5, mx + 21, my + 1).d;
    const d = Math.min(stem * 1.2, leftArc, rightArc);
    const a = 1 - smoothstep(0.9, 2.7, d);
    return a > 0 ? [126, 92, 56, a * 0.56] : null;
  });

  return { cavity, tongue, teeth, lipOpen, pout, closed };
}

/**
 * Soft plush brow shadow matching the subtle sculpted golden-brown brow dimples on master_front
 */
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
    const a = 1 - smoothstep(thick * 0.35, thick + 3.4, d);
    return a > 0 ? [168, 124, 68, a * 0.54] : null;
  });
}

function buildBlushLayer(cx, cy) {
  return paintLayer(cx - 42, cy - 28, cx + 42, cy + 28, (x, y) => {
    const d = Math.hypot((x - cx) / 29, (y - cy) / 17);
    const a = Math.pow(1 - smoothstep(0.0, 1.0, d), 1.7) * 0.62;
    return a > 0.01 ? [246, 134, 146, a] : null;
  });
}

function buildNeckShadow(cx, cy) {
  return paintLayer(cx - 95, cy - 45, cx + 95, cy + 55, (x, y) => {
    const d = Math.hypot((x - cx) / 76, (y - cy) / 34);
    const a = Math.pow(1 - smoothstep(0.15, 1.0, d), 1.5) * 0.38;
    return a > 0.01 ? [98, 66, 36, a] : null;
  });
}

/**
 * Soft fluffy golden plush tuft nestled gently on top of the puppy's crown (not hard anime spikes)
 */
function buildCrownTuft(cx, cy) {
  return paintLayer(cx - 48, cy - 32, cx + 48, cy + 28, (x, y) => {
    const d1 = distToQuadBezier(x, y, cx - 10, cy + 14, cx - 12, cy - 6, cx + 2, cy - 17);
    const d2 = distToQuadBezier(x, y, cx + 4, cy + 14, cx + 12, cy - 4, cx + 20, cy - 11);
    const w1 = 10.5 * (1 - d1.t * 0.65);
    const w2 = 8.0 * (1 - d2.t * 0.65);
    const a1 = 1 - smoothstep(w1 * 0.45, w1 + 4.0, d1.d);
    const a2 = 1 - smoothstep(w2 * 0.45, w2 + 3.5, d2.d);
    // Fade bottom into crown fur seamlessly
    const bottomBlend = 1 - smoothstep(cy + 4, cy + 18, y);
    const a = Math.max(a1, a2) * bottomBlend;
    if (a <= 0.01) return null;
    const grad = clamp((cy + 14 - y) / 34, 0, 1);
    const furNoise = ((Math.sin(x * 18.7 + y * 51.3) * 14231.5) % 1) * 6;
    return [
      clamp(Math.round(236 + grad * 14 + furNoise), 0, 255),
      clamp(Math.round(202 + grad * 18 + furNoise * 0.8), 0, 255),
      clamp(Math.round(134 + grad * 20 + furNoise * 0.5), 0, 255),
      a * 0.9,
    ];
  });
}

function inpaintNoseOnMuzzle(muzzleBuf, noseCx, noseCy) {
  const out = new Uint8ClampedArray(muzzleBuf);
  const rx = 47;
  const ry = 42;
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
  let avgR = 238, avgG = 199, avgB = 132;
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
      const isDark = out[i] < 130 && out[i + 1] < 115 && out[i + 2] < 95;
      if (d < 1.16 || (d < 1.32 && isDark)) {
        const blend = isDark ? 1 : 1 - smoothstep(0.82, 1.16, d);
        const noise = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1) * 10 - 5;
        const shade = (1 - d * 0.08) * 1.02;
        const fr = clamp(avgR * shade + noise, 0, 255);
        const fg = clamp(avgG * shade + noise * 0.85, 0, 255);
        const fb = clamp(avgB * shade + noise * 0.6, 0, 255);
        out[i] = Math.round(out[i] * (1 - blend) + fr * blend);
        out[i + 1] = Math.round(out[i + 1] * (1 - blend) + fg * blend);
        out[i + 2] = Math.round(out[i + 2] * (1 - blend) + fb * blend);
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
      if (buf[i + 3] > 200 && buf[i] < 65 && buf[i + 1] < 65 && buf[i + 2] < 65) {
        sx += x; sy += y; n++;
      }
    }
  }
  return n ? [sx / n, sy / n] : [(x0 + x1) / 2, (y0 + y1) / 2];
}

async function main() {
  console.log('Running refined zero-halo pixel-aligned extraction...');
  const masterRaw = await loadRawRGBA('assets_raw/master_front.png');
  const headRaw = await loadRawRGBA('assets_raw/layer_head_clean.png');
  const bodyRaw = await loadRawRGBA('assets_raw/layer_body_clean.png');
  const earsRaw = await loadRawRGBA('assets_raw/layer_ears_locked.png');
  const armsTailRaw = await loadRawRGBA('assets_raw/layer_arms_tail.png');
  const muzzleRaw = await loadRawRGBA('assets_raw/layer_muzzle_locked.png');

  // Aggressive anti-halo erosion + interior color bleeding so zero white seams ever appear!
  const masterAlpha = removeWhiteBg(masterRaw, 232, 1.5, 0.5);
  const headCleanFull = removeWhiteBg(headRaw, 230, 2.2, 1.0);
  const bodyCleanFull = removeWhiteBg(bodyRaw, 228, 2.4, 0.8);
  const earsClean = removeWhiteBg(earsRaw, 230, 1.8, 0.6);
  const armsTailClean = removeWhiteBg(armsTailRaw, 230, 2.0, 0.6);
  // Extra soft feather on muzzle perimeter so it melts seamlessly into plush cheek fur!
  const muzzleClean = removeWhiteBg(muzzleRaw, 230, 2.5, 4.5);

  // --- 1. Body, Sweater, Collar, and Pixel-Exact Duck Patch (all sourced from bodyAligned for ZERO ghosting!) ---
  const bodyAligned = transformBuf(bodyCleanFull, 425, 688, 1.022, 1.022, 8, 9);
  const isYellowKnit = (r, g, b) => r > 145 && g > 95 && b < 95 && (r - b) > 70;

  const bodyInner = new Uint8ClampedArray(bodyAligned);

  const sweaterTorso = maskBuf(bodyAligned, (x, y) => {
    // Smooth geometric curved boundaries (no per-pixel color thresholding -> zero jagged speckles!)
    const topRimY = 434 + Math.pow((x - 434) / 118, 2) * 24;
    const topFade = smoothstep(topRimY - 8, topRimY + 12, y);
    // Sweater bottom hem curves gently down at center (~796) and up slightly at hips (~774)
    const hemY = 795 - Math.pow((x - 434) / 145, 2) * 20;
    const bottomFade = 1 - smoothstep(hemY - 14, hemY + 6, y);
    return topFade * bottomFade;
  });

  const hoodCollar = maskBuf(bodyAligned, (x, y) => {
    const topRimY = 430 + Math.pow((x - 434) / 122, 2) * 24;
    const topFade = smoothstep(topRimY - 6, topRimY + 10, y);
    const lowerCurve = 508 + Math.cos(((x - 434) / 145) * Math.PI * 0.5) * 18;
    const bottomFade = 1 - smoothstep(lowerCurve - 18, lowerCurve + 8, y);
    return topFade * bottomFade;
  });

  // Detect exact duck button eye centers inside bodyAligned so there is 0px ghosting!
  const [deRx, deRy] = findDarkCentroid(bodyAligned, 345, 530, 435, 625);
  const [deLx, deLy] = findDarkCentroid(bodyAligned, 435, 530, 525, 625);
  console.log('Exact aligned duck eyes:', { deRx: deRx.toFixed(1), deRy: deRy.toFixed(1), deLx: deLx.toFixed(1), deLy: deLy.toFixed(1) });

  const duckEyeR = maskBuf(bodyAligned, (x, y) => {
    const d = Math.hypot((x - deRx) / 31, (y - deRy) / 31);
    return 1 - smoothstep(0.84, 1.02, d);
  });
  const duckEyeL = maskBuf(bodyAligned, (x, y) => {
    const d = Math.hypot((x - deLx) / 31, (y - deLy) / 31);
    return 1 - smoothstep(0.84, 1.02, d);
  });
  const beakCx = (deRx + deLx) * 0.5 - 3;
  const beakCy = (deRy + deLy) * 0.5 + 78;
  const duckBeak = maskBuf(bodyAligned, (x, y, r, g, b) => {
    if (x < beakCx - 86 || x > beakCx + 86 || y < beakCy - 52 || y > beakCy + 52) return 0;
    const d = Math.hypot((x - beakCx) / 76, (y - beakCy) / 46);
    if (d > 1.08) return 0;
    // Soft continuous redness score for orange beak vs yellow knit (zero hard cut ring!)
    const orangeScore = smoothstep(26, 48, r - g) * smoothstep(140, 175, r);
    const innerCore = 1 - smoothstep(0.68, 0.92, d);
    return clamp(Math.max(orangeScore, innerCore * orangeScore), 0, 1) * (1 - smoothstep(0.95, 1.08, d));
  });

  // --- 2. Arms & Cheerful Wagging Tail ---
  const armRRaw = maskBuf(armsTailClean, (x, y) => (x < 420 && y >= 430 && y <= 820 ? 1 : 0));
  const armLRaw = maskBuf(armsTailClean, (x, y) => (x > 440 && y >= 430 && y <= 820 ? 1 : 0));
  // Tuck arms slightly inward (+6 / -6) behind the sleeveless sweater torso for airtight shoulder joints
  const armR = transformBuf(armRRaw, 238, 630, 1.0, 1.0, 5, 0);
  const armL = transformBuf(armLRaw, 627, 638, 1.0, 1.0, -5, 0);

  const tailExtracted = maskBuf(armsTailClean, (x, y) => (y > 820 ? 1 : 0));
  const tailBack = transformBuf(tailExtracted, 427, 947, 0.78, 0.78, 182, -206, -8);

  // --- 3. Floppy Ears ---
  const earRRaw = maskBuf(earsClean, (x, y) => (x < 432 && y < 520 ? 1 : 0));
  const earLRaw = maskBuf(earsClean, (x, y) => (x >= 432 && y < 520 ? 1 : 0));
  const earR = transformBuf(earRRaw, 261, 334, 1.04, 1.04, 8, 2);
  const earL = transformBuf(earLRaw, 607, 325, 1.04, 1.04, -8, 3);

  // --- 4. Featureless Plush Head Base ---
  // Use clean shadow-free layer_head_clean across cheeks/temples (eliminates ear-root shadow streak!),
  // only softly blending master_front's crisp center forehead fur well inside the cheek boundary.
  const headScaled = transformBuf(headCleanFull, 432, 310, 0.86, 0.955, 1, -2);
  const faceBase = new Uint8ClampedArray(headScaled);
  for (let y = 135; y < 380; y++) {
    for (let x = 325; x < 540; x++) {
      const i = (y * W + x) * 4;
      if (faceBase[i + 3] < 40 || masterAlpha[i + 3] < 200) continue;
      const dEyeR = Math.hypot((x - 356) / 38, (y - 314) / 38);
      const dEyeL = Math.hypot((x - 517) / 38, (y - 305) / 38);
      const dMuzzle = Math.hypot((x - 438) / 122, (y - 404) / 104);
      // Stay strictly inside rx=104 so ear-root shadow near x~308..328 is NEVER blended onto the cheek!
      const dCenter = Math.hypot((x - 432) / 104, (y - 255) / 118);
      if (dEyeR < 1.0 || dEyeL < 1.0 || dMuzzle < 1.0 || dCenter > 1.0) continue;
      const keepOrig =
        smoothstep(1.0, 1.45, dEyeR) *
        smoothstep(1.0, 1.45, dEyeL) *
        smoothstep(1.0, 1.28, dMuzzle) *
        (1 - smoothstep(0.62, 1.0, dCenter)) *
        0.58;
      if (keepOrig > 0.01) {
        faceBase[i] = Math.round(faceBase[i] * (1 - keepOrig) + masterAlpha[i] * keepOrig);
        faceBase[i + 1] = Math.round(faceBase[i + 1] * (1 - keepOrig) + masterAlpha[i + 1] * keepOrig);
        faceBase[i + 2] = Math.round(faceBase[i + 2] * (1 - keepOrig) + masterAlpha[i + 2] * keepOrig);
      }
    }
  }

  // --- 5. Muzzle & Independent Black Nose ---
  const [muzNoseX, muzNoseY] = findDarkCentroid(muzzleClean, 360, 320, 520, 470);
  const muzzleAligned = transformBuf(muzzleClean, muzNoseX, muzNoseY, 0.98, 0.98, 441 - muzNoseX, 402 - muzNoseY);

  const nose = maskBuf(muzzleAligned, (x, y, r, g, b) => {
    const d = Math.hypot((x - 441) / 45, (y - 402) / 40);
    if (d > 1.14) return 0;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return (1 - smoothstep(64, 128, lum)) * (1 - smoothstep(0.95, 1.14, d));
  });
  const muzzleBase = inpaintNoseOnMuzzle(muzzleAligned, 441, 402);

  // --- 6. Eyes, Brows, Blush, Mouth, Shadow (NO crown hair tuft!) ---
  const eyeRCx = 356, eyeRCy = 314;
  const eyeLCx = 516, eyeLCy = 307;
  const eyeR = buildEyeLayers('R', eyeRCx, eyeRCy);
  const eyeL = buildEyeLayers('L', eyeLCx, eyeLCy);
  const browR = buildBrowLayer('R', eyeRCx - 4, eyeRCy - 40);
  const browL = buildBrowLayer('L', eyeLCx + 4, eyeLCy - 40);
  const blushR = buildBlushLayer(326, 368);
  const blushL = buildBlushLayer(542, 364);
  const mouth = buildMouthLayers(440, 452);
  const neckShadow = buildNeckShadow(434, 488);

  const staleTuft = path.join(PARTS_DIR, 'crown_tuft.png');
  if (fs.existsSync(staleTuft)) fs.unlinkSync(staleTuft);

  const partSpecs = [
    { id: 'tail_back', label: '蓬松小尾巴', group: 'accessory', buf: tailBack, pivot: [534 / W, 772 / H], cols: 10, rows: 10, role: 'tail' },
    { id: 'arm_R', label: '右臂毛绒爪', group: 'body', buf: armR, pivot: [308 / W, 505 / H], cols: 10, rows: 14, role: 'arm_R' },
    { id: 'arm_L', label: '左臂毛绒爪', group: 'body', buf: armL, pivot: [560 / W, 512 / H], cols: 10, rows: 14, role: 'arm_L' },
    { id: 'body_inner', label: '躯干脖颈与双腿', group: 'body', buf: bodyInner, pivot: [434 / W, 740 / H], cols: 16, rows: 36, stencilWrite: 4, role: 'body_inner' },
    { id: 'neck_shadow', label: '下巴颈部投影', group: 'body', buf: neckShadow, pivot: [434 / W, 488 / H], cols: 6, rows: 4, stencilTest: 4, role: 'neck_shadow' },
    { id: 'sweater_torso', label: '针织毛衣主体', group: 'body', buf: sweaterTorso, pivot: [434 / W, 620 / H], cols: 14, rows: 14, role: 'sweater' },
    { id: 'hood_collar', label: '连帽针织领口', group: 'body', buf: hoodCollar, pivot: [434 / W, 476 / H], cols: 12, rows: 6, role: 'hood_collar' },
    { id: 'duck_eye_R', label: '小鸭右纽扣眼', group: 'accessory', buf: duckEyeR, pivot: [deRx / W, deRy / H], cols: 4, rows: 4, role: 'duck_patch' },
    { id: 'duck_eye_L', label: '小鸭左纽扣眼', group: 'accessory', buf: duckEyeL, pivot: [deLx / W, deLy / H], cols: 4, rows: 4, role: 'duck_patch' },
    { id: 'duck_beak', label: '小鸭立体橙嘴', group: 'accessory', buf: duckBeak, pivot: [beakCx / W, beakCy / H], cols: 8, rows: 6, role: 'duck_beak' },

    { id: 'ear_R', label: '右毛绒大垂耳', group: 'head', buf: earR, pivot: [302 / W, 244 / H], cols: 10, rows: 14, role: 'ear_R' },
    { id: 'ear_L', label: '左毛绒大垂耳', group: 'head', buf: earL, pivot: [566 / W, 238 / H], cols: 10, rows: 14, role: 'ear_L' },
    { id: 'face_base', label: '洁净毛绒头模', group: 'head', buf: faceBase, pivot: [434 / W, 330 / H], cols: 14, rows: 14, stencilWrite: 5, role: 'face_base' },
    { id: 'blush_R', label: '右粉嫩腮红', group: 'face', buf: blushR, pivot: [326 / W, 368 / H], cols: 4, rows: 4, role: 'blush_R' },
    { id: 'blush_L', label: '左粉嫩腮红', group: 'face', buf: blushL, pivot: [542 / W, 364 / H], cols: 4, rows: 4, role: 'blush_L' },

    { id: 'eye_R_sclera', label: '右眼白蒙版', group: 'face', buf: eyeR.sclera, pivot: [eyeRCx / W, eyeRCy / H], cols: 8, rows: 4, stencilWrite: 1, role: 'eye_R_sclera' },
    { id: 'eye_L_sclera', label: '左眼白蒙版', group: 'face', buf: eyeL.sclera, pivot: [eyeLCx / W, eyeLCy / H], cols: 8, rows: 4, stencilWrite: 2, role: 'eye_L_sclera' },
    { id: 'eye_R_iris', label: '右琉璃豆豆眼', group: 'face', buf: eyeR.iris, pivot: [eyeRCx / W, eyeRCy / H], cols: 6, rows: 6, stencilTest: 1, role: 'eye_R_iris' },
    { id: 'eye_L_iris', label: '左琉璃豆豆眼', group: 'face', buf: eyeL.iris, pivot: [eyeLCx / W, eyeLCy / H], cols: 6, rows: 6, stencilTest: 2, role: 'eye_L_iris' },
    { id: 'eye_R_highlight_sub', label: '右眼副高光', group: 'face', buf: eyeR.hlSub, pivot: [eyeRCx / W, eyeRCy / H], cols: 4, rows: 4, stencilTest: 1, role: 'eye_R_hl_sub' },
    { id: 'eye_L_highlight_sub', label: '左眼副高光', group: 'face', buf: eyeL.hlSub, pivot: [eyeLCx / W, eyeLCy / H], cols: 4, rows: 4, stencilTest: 2, role: 'eye_L_hl_sub' },
    { id: 'eye_R_highlight_main', label: '右眼主高光', group: 'face', buf: eyeR.hlMain, pivot: [eyeRCx / W, eyeRCy / H], cols: 4, rows: 4, stencilTest: 1, role: 'eye_R_hl_main' },
    { id: 'eye_L_highlight_main', label: '左眼主高光', group: 'face', buf: eyeL.hlMain, pivot: [eyeLCx / W, eyeLCy / H], cols: 4, rows: 4, stencilTest: 2, role: 'eye_L_hl_main' },
    { id: 'eye_R_starry', label: '右星星眼高光', group: 'face', buf: eyeR.starry, pivot: [eyeRCx / W, eyeRCy / H], cols: 4, rows: 4, stencilTest: 1, role: 'eye_R_starry' },
    { id: 'eye_L_starry', label: '左星星眼高光', group: 'face', buf: eyeL.starry, pivot: [eyeLCx / W, eyeLCy / H], cols: 4, rows: 4, stencilTest: 2, role: 'eye_L_starry' },
    { id: 'eye_R_lashes_lower', label: '右下眼睑线', group: 'face', buf: eyeR.lashesLower, pivot: [eyeRCx / W, (eyeRCy + 15) / H], cols: 6, rows: 2, role: 'eye_R_lower' },
    { id: 'eye_L_lashes_lower', label: '左下眼睑线', group: 'face', buf: eyeL.lashesLower, pivot: [eyeLCx / W, (eyeLCy + 15) / H], cols: 6, rows: 2, role: 'eye_L_lower' },
    { id: 'eye_R_lashes_upper', label: '右上眼睑线', group: 'face', buf: eyeR.lashesUpper, pivot: [eyeRCx / W, (eyeRCy - 15) / H], cols: 8, rows: 4, role: 'eye_R_upper' },
    { id: 'eye_L_lashes_upper', label: '左上眼睑线', group: 'face', buf: eyeL.lashesUpper, pivot: [eyeLCx / W, (eyeLCy - 15) / H], cols: 8, rows: 4, role: 'eye_L_upper' },
    { id: 'eye_R_closed', label: '右微笑闭眼线', group: 'face', buf: eyeR.closed, pivot: [eyeRCx / W, eyeRCy / H], cols: 8, rows: 4, role: 'eye_R_closed' },
    { id: 'eye_L_closed', label: '左微笑闭眼线', group: 'face', buf: eyeL.closed, pivot: [eyeLCx / W, eyeLCy / H], cols: 8, rows: 4, role: 'eye_L_closed' },
    { id: 'brow_R', label: '右毛绒眉', group: 'face', buf: browR, pivot: [(eyeRCx - 4) / W, (eyeRCy - 40) / H], cols: 8, rows: 2, role: 'brow_R' },
    { id: 'brow_L', label: '左毛绒眉', group: 'face', buf: browL, pivot: [(eyeLCx + 4) / W, (eyeLCy - 40) / H], cols: 8, rows: 2, role: 'brow_L' },

    { id: 'muzzle_base', label: '立体毛绒吻部', group: 'face', buf: muzzleBase, pivot: [440 / W, 405 / H], cols: 10, rows: 10, role: 'muzzle' },
    { id: 'mouth_cavity', label: '口腔蒙版', group: 'face', buf: mouth.cavity, pivot: [440 / W, 454 / H], cols: 8, rows: 6, stencilWrite: 3, role: 'mouth_cavity' },
    { id: 'mouth_tongue', label: '粉嫩小狗舌头', group: 'face', buf: mouth.tongue, pivot: [440 / W, 468 / H], cols: 6, rows: 4, stencilTest: 3, role: 'mouth_tongue' },
    { id: 'mouth_teeth', label: '奶白小犬齿', group: 'face', buf: mouth.teeth, pivot: [440 / W, 449 / H], cols: 6, rows: 2, stencilTest: 3, role: 'mouth_teeth' },
    { id: 'mouth_lip_open', label: '张嘴唇廓', group: 'face', buf: mouth.lipOpen, pivot: [440 / W, 454 / H], cols: 8, rows: 6, role: 'mouth_lip_open' },
    { id: 'mouth_pout', label: '嘟嘴口型', group: 'face', buf: mouth.pout, pivot: [440 / W, 456 / H], cols: 6, rows: 4, role: 'mouth_pout' },
    { id: 'mouth_closed', label: '闭嘴微笑弧线', group: 'face', buf: mouth.closed, pivot: [440 / W, 452 / H], cols: 8, rows: 4, role: 'mouth_closed' },
    { id: 'nose', label: '黑绒圆鼻头', group: 'face', buf: nose, pivot: [441 / W, 402 / H], cols: 4, rows: 4, role: 'nose' },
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
      src: `./model/parts/${p.id}.png`,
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
      compositeOver(composite, p.buf, p.id === 'mouth_closed' ? 0.35 : 1);
    }
  }

  const manifest = {
    version: '1.0.0',
    name: '小笨笨',
    canvasWidth: W,
    canvasHeight: H,
    anchors: {
      canvasW: W,
      canvasH: H,
      neckPivot: [434, 492],
      headPivot: [434, 386],
      bodyPivot: [434, 835],
      eyeR: [eyeRCx, eyeRCy],
      eyeL: [eyeLCx, eyeLCy],
      nose: [441, 402],
      mouth: [440, 452],
      muzzle: [440, 405],
      earR: [302, 244],
      earL: [566, 238],
      shoulderR: [308, 505],
      shoulderL: [560, 512],
      tailPivot: [534, 772],
      duckCenter: [beakCx, beakCy - 30],
    },
    parts: rigParts,
  };

  fs.writeFileSync(RIG_OUT, JSON.stringify(manifest, null, 2));
  const compPng = new PNG({ width: W, height: H });
  compPng.data.set(composite);
  fs.writeFileSync(SANITY_OUT, PNG.sync.write(compPng));
  console.log(`Done: ${rigParts.length} clean parts written.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
