import { spawn, execFileSync, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { chromium, type Page } from 'playwright';
import { EXTENDED_DURATION, FPS, LOOP_DURATION } from '../src/timeline.ts';

const WIDTH = 1920;
const HEIGHT = 1080;
const EXPECTED_RGBA_BYTES = WIDTH * HEIGHT * 4;
const WORKERS = 4;
const DIST_DIR = path.resolve('dist');
const DEMO_DIR = path.resolve('demo');
const PREVIEW_DIR = path.resolve('demo/preview');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

function startCaptureServer(
  rootDir: string,
  frameStore: Map<number, Buffer>,
  httpErrors: string[]
): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const urlPath = parsedUrl.pathname;

      // Fast lossless raw-RGBA frame ingestion keyed by frame index ?f=<idx>
      if (req.method === 'POST' && urlPath === '/frame') {
        const frameIdx = Number(parsedUrl.searchParams.get('f'));
        if (!Number.isInteger(frameIdx)) {
          res.statusCode = 400;
          res.end('Missing frame index');
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        req.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          total += chunk.length;
        });
        req.on('end', () => {
          const full = total === chunks[0]?.length ? chunks[0] : Buffer.concat(chunks, total);
          if (full.length !== EXPECTED_RGBA_BYTES) {
            res.statusCode = 400;
            res.end(`Expected ${EXPECTED_RGBA_BYTES} bytes, got ${full.length}`);
            return;
          }
          frameStore.set(frameIdx, full);
          res.statusCode = 200;
          res.end('ok');
        });
        return;
      }

      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.join(rootDir, rel);
      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath)) {
        httpErrors.push(`HTTP 404 ${urlPath}`);
        res.statusCode = 404;
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath);
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      fs.createReadStream(fullPath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind server'));
        return;
      }
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function launchBrowser() {
  const launchArgs = [
    '--enable-unsafe-webgpu',
    '--use-gl=angle',
    '--use-angle=vulkan',
    '--enable-features=Vulkan',
    '--ignore-gpu-blocklist',
    '--enable-webgl',
    '--no-sandbox',
    `--window-size=${WIDTH},${HEIGHT}`
  ];
  return chromium.launch({
    executablePath: fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined,
    headless: true,
    args: launchArgs
  });
}

async function run(): Promise<void> {
  const isPreview = process.argv.includes('--preview');
  const is30s = process.argv.includes('--30s') || process.argv.includes('--duration=30');
  const isQaOnly = process.argv.includes('--qa-extract');
  const forceWebGL = process.argv.includes('--webgl');
  const noPost = process.argv.includes('--nopost');

  const duration = is30s ? EXTENDED_DURATION : LOOP_DURATION;
  const totalFrames = Math.round(duration * FPS);
  const outMp4 = path.join(DEMO_DIR, is30s ? 'frog-bike-street-30s.mp4' : 'frog-bike-street.mp4');
  const outProbe = path.join(DEMO_DIR, is30s ? 'frog-bike-street-30s-ffprobe.txt' : 'frog-bike-street-ffprobe.txt');
  const outMidPng = path.join(DEMO_DIR, is30s ? 'frog-bike-street-30s-mid.png' : 'frog-bike-street-mid.png');
  const audioWav = path.join(DEMO_DIR, is30s ? 'frog-bike-street-30s-audio.wav' : 'frog-bike-street-audio.wav');

  if (isQaOnly) {
    extractQaFramesFromMp4(outMp4, outMidPng, is30s);
    return;
  }

  console.log('Ensuring fresh dist bundle...');
  execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });

  fs.mkdirSync(DEMO_DIR, { recursive: true });
  const frameStore = new Map<number, Buffer>();
  const errors: string[] = [];
  const { server, url } = await startCaptureServer(DIST_DIR, frameStore, errors);
  const browser = await launchBrowser();

  try {
    const queryParts = ['capture=1'];
    if (is30s) queryParts.push('duration=30');
    if (forceWebGL) queryParts.push('webgl=1');
    if (noPost) queryParts.push('nopost=1');
    const pageUrl = `${url}/?${queryParts.join('&')}`;

    if (isPreview) {
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      page.on('pageerror', (err) => errors.push(err.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      await page.goto(pageUrl, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => Boolean((window as unknown as { __frogApp?: unknown }).__frogApp), {
        timeout: 45000
      });
      await page.evaluate(async () => {
        const app = (window as unknown as { __frogApp?: { ready?: Promise<void> } }).__frogApp;
        if (app?.ready) await app.ready;
      });
      const diag = await page.evaluate(() =>
        (window as unknown as { __frogApp: { getDiagnostics(): unknown } }).__frogApp.getDiagnostics()
      );
      console.log('Renderer diagnostics:', JSON.stringify(diag));
      const cdp = await context.newCDPSession(page);
      fs.mkdirSync(PREVIEW_DIR, { recursive: true });
      const previewTimes = is30s
        ? [1.5, 6.4, 10.8, 14.8, 18.5, 22.0, 25.5, 29.0]
        : [0.4, 1.0, 4.0, 4.45, 7.0, 8.35, 9.0, 9.22, 11.5, 13.5];
      const prefix = `${is30s ? '30s_' : ''}${forceWebGL ? 'webgl_' : ''}${noPost ? 'nopost_' : ''}`;
      console.log(`Capturing ${previewTimes.length} preview frames (${duration}s mode) at ${WIDTH}x${HEIGHT}...`);
      const t0 = Date.now();
      for (const sec of previewTimes) {
        await page.evaluate((ts) => {
          (window as unknown as { __frogApp: { renderAt(t: number): void } }).__frogApp.renderAt(ts);
        }, sec);
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const name = `${prefix}t_${sec.toFixed(2).replace('.', '_')}s.png`;
        fs.writeFileSync(path.join(PREVIEW_DIR, name), Buffer.from(data, 'base64'));
        console.log(`  saved demo/preview/${name}`);
      }
      console.log(`Preview capture finished in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
      if (errors.length > 0) {
        console.error('Browser errors detected:', errors);
        process.exitCode = 1;
      }
      return;
    }

    // Generate matching procedural audio track
    console.log(`Generating ${duration}s procedural audio track...`);
    execFileSync('npx', ['tsx', 'scripts/generate-audio.ts', ...(is30s ? ['--30s'] : [])], { stdio: 'inherit' });

    // Launch WORKERS parallel deterministic pages sharing the same pure function of t!
    console.log(`Launching ${WORKERS} parallel WebGL2 render workers...`);
    const pages: Page[] = [];
    for (let w = 0; w < WORKERS; w++) {
      const ctx = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
      const p = await ctx.newPage();
      p.on('pageerror', (err) => errors.push(err.message));
      p.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      await p.goto(pageUrl, { waitUntil: 'networkidle' });
      await p.waitForFunction(() => Boolean((window as unknown as { __frogApp?: unknown }).__frogApp), {
        timeout: 45000
      });
      await p.evaluate(async () => {
        const app = (window as unknown as { __frogApp?: { ready?: Promise<void> } }).__frogApp;
        if (app?.ready) await app.ready;
      });
      if (w === 0) {
        const diag = await p.evaluate(() =>
          (window as unknown as { __frogApp: { getDiagnostics(): unknown } }).__frogApp.getDiagnostics()
        );
        console.log('Capture worker diagnostics:', JSON.stringify(diag));
      }
      pages.push(p);
    }

    console.log(`Recording ${totalFrames} frames (${duration}s @ ${FPS}fps, ${WIDTH}x${HEIGHT}) -> ${outMp4}`);
    const ffmpegArgs = [
      '-y',
      '-f', 'rawvideo',
      '-vcodec', 'rawvideo',
      '-pix_fmt', 'rgba',
      '-s', `${WIDTH}x${HEIGHT}`,
      '-r', String(FPS),
      '-i', 'pipe:0',
      '-i', audioWav,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'libx264',
      '-profile:v', 'high',
      '-pix_fmt', 'yuv420p',
      '-crf', '20',
      '-preset', 'medium',
      '-movflags', '+faststart',
      '-c:a', 'aac',
      '-ar', '48000',
      '-ac', '2',
      '-b:a', '192k',
      '-shortest',
      outMp4
    ];

    const ff: ChildProcessByStdio<Writable, null, null> = spawn('ffmpeg', ffmpegArgs, {
      stdio: ['pipe', 'inherit', 'inherit']
    });
    const ffDone = new Promise<void>((resolve, reject) => {
      ff.on('error', reject);
      ff.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}`));
      });
    });

    const startMs = Date.now();

    // Render deterministic batches of WORKERS frames in parallel, then pipe in strict sequential order into ffmpeg!
    for (let baseF = 0; baseF < totalFrames; baseF += WORKERS) {
      const batchCount = Math.min(WORKERS, totalFrames - baseF);
      const jobs: Promise<void>[] = [];
      for (let k = 0; k < batchCount; k++) {
        const f = baseF + k;
        const t = f / FPS;
        const endpoint = `${url}/frame?f=${f}`;
        jobs.push(
          pages[k].evaluate(
            ({ ts, ep }) =>
              (
                window as unknown as {
                  __frogApp: { renderAndPushFrame(t: number, postUrl: string): Promise<void> };
                }
              ).__frogApp.renderAndPushFrame(ts, ep),
            { ts: t, ep: endpoint }
          )
        );
      }
      await Promise.all(jobs);

      for (let k = 0; k < batchCount; k++) {
        const f = baseF + k;
        const buf = frameStore.get(f);
        if (!buf) throw new Error(`Missing frame buffer ${f}`);
        frameStore.delete(f);
        if (!ff.stdin.write(buf)) {
          await new Promise<void>((resolve) => ff.stdin.once('drain', resolve));
        }
      }

      const lastF = baseF + batchCount - 1;
      if (Math.floor(lastF / 180) !== Math.floor((baseF - 1) / 180) || lastF === totalFrames - 1) {
        const elapsed = (Date.now() - startMs) / 1000;
        const rate = (lastF + 1) / Math.max(0.01, elapsed);
        console.log(
          `  frame ${lastF + 1}/${totalFrames} (t=${(lastF / FPS).toFixed(2)}s) | ${rate.toFixed(1)} fps | ${elapsed.toFixed(1)}s elapsed`
        );
      }
    }

    ff.stdin.end();
    await ffDone;

    if (errors.length > 0) {
      console.error('Browser errors occurred during recording:', errors);
      process.exitCode = 1;
    }

    // Write ffprobe metadata report
    const probeText = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_format', '-show_streams', outMp4],
      { encoding: 'utf-8' }
    );
    fs.writeFileSync(outProbe, probeText);
    console.log(`Saved ffprobe output -> ${outProbe}`);

    // Extract midpoint & QA inspection frames directly from the final encoded MP4
    extractQaFramesFromMp4(outMp4, outMidPng, is30s);
    console.log(`Total recording + encode time: ${((Date.now() - startMs) / 1000).toFixed(1)}s`);
  } finally {
    await browser.close();
    server.close();
  }
}

function extractQaFramesFromMp4(outMp4: string, outMidPng: string, is30s: boolean): void {
  const qaDir = path.join(DEMO_DIR, is30s ? 'qa-30s' : 'qa');
  fs.mkdirSync(qaDir, { recursive: true });
  const qaTimes = is30s
    ? [1.5, 6.4, 10.8, 14.8, 18.5, 22.0, 25.5, 29.0]
    : [1.0, 4.0, 7.0, 9.0, 11.5, 13.5];
  for (const sec of qaTimes) {
    const outPng = path.join(qaDir, `qa_${sec.toFixed(1).replace('.', '_')}s.png`);
    execFileSync(
      'ffmpeg',
      ['-y', '-ss', sec.toFixed(3), '-i', outMp4, '-frames:v', '1', outPng],
      { stdio: 'pipe' }
    );
  }
  const midSec = is30s ? '15.000' : '7.000';
  execFileSync(
    'ffmpeg',
    ['-y', '-ss', midSec, '-i', outMp4, '-frames:v', '1', outMidPng],
    { stdio: 'pipe' }
  );
  console.log(`Extracted QA frames (${qaTimes.join(', ')}s) + mid (${midSec}s) from ${outMp4}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
