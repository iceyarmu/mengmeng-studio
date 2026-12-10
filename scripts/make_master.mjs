import sharp from 'sharp';
import fs from 'node:fs';

const INPUT = 'assets_raw/reference_input.jpg';
const OUT = 'assets_raw/master_front.png';
const W = 864;
const H = 1152;

async function main() {
  const meta = await sharp(INPUT).metadata();
  console.log('Input metadata:', meta.width, meta.height);

  // Extract raw pixels to find character bounding box (non-white pixels)
  const { data, info } = await sharp(INPUT).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let minX = info.width, maxX = 0, minY = info.height, maxY = 0;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const idx = (y * info.width + x) * 4;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2];
      if (r < 246 || g < 246 || b < 246) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  console.log('Character bbox in input:', { minX, maxX, minY, maxY, bw: maxX - minX + 1, bh: maxY - minY + 1 });

  // Fit character nicely inside 864x1152 with comfortable breathing room (top ~110px, bottom ~90px -> char height ~952px)
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const targetCharH = 920;
  const scale = Math.min(targetCharH / bh, 720 / bw);
  const newW = Math.round(bw * scale);
  const newH = Math.round(bh * scale);
  const offsetX = Math.round((W - newW) / 2);
  const offsetY = Math.round((H - newH) / 2) + 12;

  const cropped = await sharp(INPUT)
    .extract({ left: minX, top: minY, width: bw, height: bh })
    .resize(newW, newH, { kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer();

  await sharp({
    create: { width: W, height: H, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } }
  })
    .composite([{ input: cropped, left: offsetX, top: offsetY }])
    .png()
    .toFile(OUT);

  console.log('Saved canonical master_front.png:', { W, H, offsetX, offsetY, newW, newH, scale: scale.toFixed(4) });
}

main().catch((e) => { console.error(e); process.exit(1); });
