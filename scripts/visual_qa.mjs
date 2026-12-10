import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const DIST_DIR = path.resolve('dist');
const OUT_DIR = path.resolve('qa_shots');
fs.mkdirSync(OUT_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

function findExecutable() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.join(process.env.HOME || '', 'Library/Caches/ms-playwright/chromium-1200/chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
    path.join(process.env.HOME || '', 'Library/Caches/ms-playwright/chromium-1187/chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

async function waitFrames(page, ms = 450) {
  await page.waitForTimeout(ms);
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      )
  );
}

async function main() {
  const { server, url } = await startStaticServer();
  const executablePath = findExecutable();
  console.log('QA Server:', url, 'Browser:', executablePath || 'default');

  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'],
  });

  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];

  const attachListeners = (page, tag) => {
    page.on('pageerror', (err) => pageErrors.push(`[${tag}] ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`[${tag}] ${msg.text()}`);
    });
    page.on('response', (resp) => {
      if (resp.status() >= 400) failedRequests.push(`[${tag}] ${resp.status()} ${resp.url()}`);
    });
    page.on('requestfailed', (req) => {
      failedRequests.push(`[${tag}] FAILED ${req.url()} (${req.failure()?.errorText})`);
    });
  };

  try {
    // --- 1. Desktop 1440x900 Matrix ---
    const dCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    const dPage = await dCtx.newPage();
    attachListeners(dPage, 'desktop');

    await dPage.goto(url, { waitUntil: 'networkidle' });
    await dPage.waitForFunction(() => Boolean(window.__studioDemo));
    await waitFrames(dPage, 700);

    // Desktop 1: Default character (Mengmeng) neutral idle — verify left-most default, NO crown tuft, small round tail, single clean lower mouth seam!
    await dPage.evaluate(() => {
      window.__studioDemo.setMode('manual');
      window.__studioDemo.selectExpression('neutral');
      window.__studioDemo.setParams({ ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleZ: 0 });
    });
    await waitFrames(dPage, 400);
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop_01_mengmeng_default.png') });

    // Desktop 2: Mengmeng Happy + Tongue Out + Extreme Tilt (verify open mouth at real lower seam!)
    await dPage.evaluate(() => {
      window.__studioDemo.selectExpression('happy');
      window.__studioDemo.setParams({
        ParamAngleX: -14,
        ParamAngleY: 10,
        ParamAngleZ: -8,
        ParamBodyAngleX: -6,
        ParamBodyAngleZ: -7,
        ParamEyeLOpen: 0.1,
        ParamEyeROpen: 0.1,
        ParamEyeLSmile: 1,
        ParamEyeRSmile: 1,
        ParamMouthOpenY: 0.78,
        ParamMouthForm: 1,
        ParamTongueOut: 0.9,
        ParamCheek: 0.65,
        ParamEarPerk: 0.75,
        ParamTailWag: 1.0,
        ParamArmWave: 0.4,
      });
    });
    await waitFrames(dPage, 500);
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop_02_mengmeng_happy.png') });

    // Desktop 3: Switch to Xiaobenben via top-left switcher button (Starry + Extreme Tilt)
    await dPage.getByRole('button', { name: '小笨笨', exact: true }).click();
    await waitFrames(dPage, 900);
    await dPage.evaluate(() => {
      window.__studioDemo.selectExpression('starry');
      window.__studioDemo.setParams({
        ParamAngleX: 18,
        ParamAngleY: 12,
        ParamAngleZ: 10,
        ParamBodyAngleX: 8,
        ParamBodyAngleZ: 10,
        ParamEyeLOpen: 1.15,
        ParamEyeROpen: 1.15,
        ParamEyeBallX: 0.65,
        ParamEyeBallY: 0.35,
        ParamEyeStarry: 1.0,
        ParamMouthOpenY: 0.68,
        ParamMouthForm: 0.6,
        ParamMouthFunnel: 0.2,
        ParamCheek: 0.45,
        ParamEarPerk: 0.85,
      });
    });
    await waitFrames(dPage, 500);
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop_03_xiaobenben_starry.png') });

    // Desktop 4: Back to Mengmeng zoomed-in muzzle close-up verification
    await dPage.getByRole('button', { name: '萌萌', exact: true }).click();
    await waitFrames(dPage, 900);
    await dPage.evaluate(() => {
      window.__studioDemo.selectExpression('neutral');
      window.__studioDemo.setParams({ ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleZ: 0 });
      window.__studioDemo.setRenderView({ zoom: 2.1, panX: 0, panY: -0.32 });
    });
    await waitFrames(dPage, 400);
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop_04_mengmeng_mouth_closeup.png') });

    await dCtx.close();

    // --- 2. Mobile 390x844 @ 2x Touch Matrix ---
    const mCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const mPage = await mCtx.newPage();
    attachListeners(mPage, 'mobile');

    await mPage.goto(url, { waitUntil: 'networkidle' });
    await mPage.waitForFunction(() => Boolean(window.__studioDemo));
    await waitFrames(mPage, 700);

    // Mobile 1: Home view (clean full body + floating mode pill + 5-tab dock)
    await mPage.evaluate(() => {
      window.__studioDemo.setMode('manual');
      window.__studioDemo.selectExpression('neutral');
      window.__studioDemo.setParams({ ParamAngleX: 5, ParamAngleY: 3, ParamAngleZ: -3 });
    });
    await waitFrames(mPage, 400);
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile_01_home.png') });

    // Mobile 2: Expression sheet open (verify crown tuft & ears stay clear of top bar!)
    await mPage.evaluate(() => {
      window.__studioDemo.setMobileSheet('expr');
      window.__studioDemo.selectExpression('wink');
      window.__studioDemo.setParams({
        ParamAngleX: -6,
        ParamAngleY: 4,
        ParamAngleZ: 6,
        ParamEyeLOpen: 0.08,
        ParamEyeROpen: 1.05,
        ParamEyeLSmile: 1,
        ParamMouthOpenY: 0.42,
        ParamMouthForm: 0.85,
        ParamTongueOut: 0.45,
        ParamCheek: 0.5,
      });
    });
    await waitFrames(mPage, 650);
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile_02_expr_sheet.png') });

    // Mobile 3: Dark mode + Tracking sheet idle (verify ZERO idle PiP overlapping ears!)
    await mPage.evaluate(() => {
      window.__studioDemo.setTheme('dark');
      window.__studioDemo.setMobileSheet('track');
      window.__studioDemo.selectExpression('neutral');
      window.__studioDemo.setParams({ ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0 });
    });
    await waitFrames(mPage, 500);
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile_03_dark_track_idle.png') });

    // Mobile 4: Active Privacy Mode mock tracking (compact top-right PiP + 30 FPS + YAW/PITCH/ROLL)
    await mPage.evaluate(() => {
      window.__studioDemo.setMockTracking({
        active: true,
        privacyMode: true,
        yaw: 11.4,
        pitch: -5.2,
        roll: 6.3,
        mouthOpen: 0.45,
        eyeOpen: 1.0,
        fps: 30,
      });
    });
    await waitFrames(mPage, 600);
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile_04_privacy_pip_active.png') });

    // Mobile 5: Switch to Xiaobenben via top-left mobile switcher
    await mPage.evaluate(() => {
      window.__studioDemo.setMockTracking({ active: false });
      window.__studioDemo.setTheme('light');
      window.__studioDemo.setMobileSheet('expr');
    });
    await mPage.getByRole('button', { name: '小笨笨', exact: true }).click();
    await waitFrames(mPage, 900);
    await mPage.evaluate(() => {
      window.__studioDemo.selectExpression('starry');
      window.__studioDemo.setParams({
        ParamAngleX: 10,
        ParamAngleY: 6,
        ParamAngleZ: 6,
        ParamEyeLOpen: 1.15,
        ParamEyeROpen: 1.15,
        ParamEyeStarry: 1.0,
        ParamMouthOpenY: 0.58,
        ParamMouthForm: 0.7,
        ParamCheek: 0.5,
      });
    });
    await waitFrames(mPage, 550);
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile_05_xiaobenben_starry.png') });

    await mCtx.close();
  } finally {
    await browser.close();
    server.close();
  }

  console.log('=== Visual QA Report ===');
  console.log('pageErrors:', pageErrors.length, pageErrors);
  console.log('consoleErrors:', consoleErrors.length, consoleErrors);
  console.log('failedRequests:', failedRequests.length, failedRequests);

  if (pageErrors.length > 0 || consoleErrors.length > 0 || failedRequests.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
