#!/usr/bin/env node
// Records the README demo: runs the scripted stack agent (examples/solve-stack.mjs)
// against dist/cli.js while a headless Chromium page shows the live viewer, then
// turns the Playwright video into docs/demo.mp4 + docs/demo.gif (ffmpeg) and
// saves the camera views the agent asked for as docs/camera-*.png.
//
//   npm run build && node scripts/record-demo.mjs [--seed 3]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { solveStack, caller } from "../examples/solve-stack.mjs";
import { findBrowsers } from "../dist/viewer/headless.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const docs = join(root, "docs");
const seedArg = process.argv.indexOf("--seed");
const seed = seedArg >= 0 ? Number(process.argv[seedArg + 1]) : 3;
const W = 1280, H = 720;
const work = mkdtempSync(join(tmpdir(), "benchtop-demo-"));
mkdirSync(docs, { recursive: true });

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(root, "dist", "cli.js"), "--port", "7460"],
  env: { ...process.env, BENCHTOP_OUT: join(work, "views") },
  stderr: "inherit",
});
const client = new Client({ name: "record-demo", version: "1.0.0" });
await client.connect(transport);
const call = caller(client, () => {});
const { body: first } = await call("get_state");
const url = first.viewer.url;

const browser = findBrowsers()[0];
if (!browser) throw new Error("no Chromium found; run `npx playwright install chromium`");
const gl = process.env.BENCHTOP_GL === "swiftshader" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=gl-egl"];
const b = await chromium.launch({ executablePath: browser.executablePath, headless: true, args: [...gl, "--hide-scrollbars"] });
const context = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, recordVideo: { dir: work, size: { width: W, height: H } } });
const page = await context.newPage();
const t0 = Date.now();
await page.goto(url);
await page.waitForFunction(() => window.__benchtop?.ready === true, null, { timeout: 60000 });
await page.waitForTimeout(1200);
const startOffset = (Date.now() - t0) / 1000;

const { score, images } = await solveStack(client, { seed, views: true });
await page.waitForTimeout(1800);
const duration = (Date.now() - t0) / 1000 - startOffset;
await page.screenshot({ path: join(work, "final.png") });
await context.close();
await b.close();
await client.close();
console.log(`stack task: success=${score.success} score=${score.score}`);

for (const [cam, data] of Object.entries(images)) if (data) writeFileSync(join(docs, `camera-${cam}.png`), Buffer.from(data, "base64"));

const webm = readdirSync(work).find((f) => f.endsWith(".webm"));
const src = join(work, webm);
const ff = (args) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-threads", "4", ...args], { stdio: "inherit" });
const trim = ["-ss", startOffset.toFixed(2), "-t", duration.toFixed(2)];
ff([...trim, "-i", src, "-vf", "scale=1280:-2,fps=30", "-c:v", "libx264", "-preset", "slow", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", join(docs, "demo.mp4")]);
const palette = join(work, "palette.png");
// light temporal denoise keeps video-codec noise out of the GIF (about 3x smaller)
const gifScale = "fps=10,scale=800:-1:flags=lanczos,hqdn3d=2:2:3:3";
// (cut from the H.264 file: its smoother frames compress better than the raw webm)
const mp4 = join(docs, "demo.mp4");
ff(["-i", mp4, "-vf", `${gifScale},palettegen=max_colors=128:stats_mode=diff`, palette]);
ff(["-i", mp4, "-i", palette, "-lavfi", `${gifScale}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, join(docs, "demo.gif")]);
if (!process.env.KEEP_DEMO_WORK) rmSync(work, { recursive: true, force: true });
else console.log(`kept ${work}`);
console.log(`wrote docs/demo.mp4, docs/demo.gif (${duration.toFixed(1)} s) and ${Object.keys(images).length} camera views`);
process.exit(score.success ? 0 : 1);
