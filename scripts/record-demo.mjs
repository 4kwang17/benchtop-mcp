#!/usr/bin/env node
// Records the README demo: runs the scripted stack agent (examples/solve-stack.mjs)
// against dist/cli.js while a headless Chromium page shows the live viewer, then
// turns the Playwright video into docs/demo.mp4 + docs/demo.gif (ffmpeg) and
// saves the camera views the agent asked for as docs/camera-*.png.
//
//   npm run build && node scripts/record-demo.mjs [--seed 3] [--run RUN.json] [--out DIR] [--gif-max-mb 3.5]
//
// --run replays the tool calls of a benchtop-run/1 file (for example an LLM
// episode recorded by `benchtop-mcp eval`) instead of the scripted agent, and
// checks that every replayed result, check_task included, matches the recording.
// --out writes demo.mp4, demo.gif and camera-*.png to DIR instead of docs/.
// --gif-max-mb re-encodes the GIF with fewer colours, then fewer frames per
// second, until it is at most that many megabytes (10^6 bytes).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { solveStack } from "../examples/solve-stack.mjs";
import { findBrowsers } from "../dist/viewer/headless.js";
import { CallRecorder, tapTransport } from "../dist/record/tap.js";
import { readRun } from "../dist/record/runfile.js";
import { firstDivergence, replayable } from "../dist/record/replay.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const flag = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const docs = flag("--out") ? resolve(flag("--out")) : join(root, "docs");
const seed = flag("--seed") !== undefined ? Number(flag("--seed")) : 3;
const run = flag("--run") ? readRun(resolve(flag("--run"))) : null;
const W = 1280, H = 720;
const work = mkdtempSync(join(tmpdir(), "benchtop-demo-"));
mkdirSync(docs, { recursive: true });
const wall0 = performance.now();

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(root, "dist", "cli.js"), "--port", "7460"],
  env: { ...process.env, BENCHTOP_OUT: join(work, "views") },
  stderr: "pipe",
});
// The viewer URL comes from the server's startup line on stderr, not from a tool
// call, so the notebook in the video lists only the agent's own calls.
const viewerUrl = new Promise((ok, fail) => {
  let buf = "";
  transport.stderr.on("data", (d) => {
    process.stderr.write(d);
    buf += d;
    const m = buf.match(/viewer at (http:\/\/127\.0\.0\.1:\d+\/)/);
    if (m) ok(m[1]);
  });
  setTimeout(() => fail(new Error("the server printed no viewer URL within 60 s")), 60000).unref();
});
const recorder = new CallRecorder();
const client = new Client({ name: "record-demo", version: "1.0.0" });
await client.connect(run ? tapTransport(transport, recorder.sink) : transport);
const url = await viewerUrl;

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

/** Replay a run file's calls (failed ones too) and compare each result with the recording. */
async function replayRun() {
  const images = {};
  for (const c of run.calls) {
    try {
      const [name, args] = replayable(c.name, c.args); // open_viewer would open a window: swapped for list_tasks
      const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 600000 });
      const img = res.content?.find((x) => x.type === "image");
      if (c.name === "get_camera_view" && img) images[c.args.camera] = img.data;
    } catch {
      // JSON-RPC errors: the recorder has the raw response
    }
  }
  const div = firstDivergence(run.calls, recorder.calls);
  const lastCheck = run.calls.findLastIndex((c) => c.name === "check_task");
  const checkMatches = lastCheck >= 0 && (div === null || div.index > lastCheck);
  const score = recorder.calls[lastCheck]?.body ?? null;
  console.log(`replayed ${run.calls.length} calls: ${div ? `call #${div.index + 1} ${div.name} differs from the recording` : "every result matches the recording"}`);
  console.log(`check_task recorded: success=${run.final?.check?.success} score=${run.final?.check?.score}; replayed: success=${score?.success} score=${score?.score} (${checkMatches ? "identical" : "DIFFERENT"})`);
  return { score: { ...(score ?? {}), success: score?.success === true && checkMatches }, images };
}

const { score, images } = run ? await replayRun() : await solveStack(client, { seed, views: true });
await page.waitForTimeout(1800);
const duration = (Date.now() - t0) / 1000 - startOffset;
await page.screenshot({ path: join(work, "final.png") });
await context.close();
await b.close();
await client.close();
console.log(`${run ? `${run.task} seed ${run.seed} (replayed run)` : "stack task"}: success=${score.success} score=${score.score}`);

for (const [cam, data] of Object.entries(images)) if (data) writeFileSync(join(docs, `camera-${cam}.png`), Buffer.from(data, "base64"));

const webm = readdirSync(work).find((f) => f.endsWith(".webm"));
const src = join(work, webm);
const ff = (args) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-threads", "4", ...args], { stdio: "inherit" });
const trim = ["-ss", startOffset.toFixed(2), "-t", duration.toFixed(2)];
ff([...trim, "-i", src, "-vf", "scale=1280:-2,fps=30", "-c:v", "libx264", "-preset", "slow", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", join(docs, "demo.mp4")]);
const palette = join(work, "palette.png");
// (cut from the H.264 file: its smoother frames compress better than the raw webm)
const mp4 = join(docs, "demo.mp4");
const gif = join(docs, "demo.gif");
function encodeGif(fps, colors) {
  // light temporal denoise keeps video-codec noise out of the GIF (about 3x smaller)
  const gifScale = `fps=${fps},scale=800:-1:flags=lanczos,hqdn3d=2:2:3:3`;
  ff(["-i", mp4, "-vf", `${gifScale},palettegen=max_colors=${colors}:stats_mode=diff`, palette]);
  ff(["-i", mp4, "-i", palette, "-lavfi", `${gifScale}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, gif]);
  return statSync(gif).size;
}
// --gif-max-mb N (decimal MB): step down colours, then frame rate, until the GIF fits
const gifMax = flag("--gif-max-mb") !== undefined ? Number(flag("--gif-max-mb")) * 1e6 : Infinity;
const steps = [[10, 128], [10, 96], [10, 64], [8, 64], [6, 64]];
let gifBytes = 0;
for (const [i, [fps, colors]] of steps.entries()) {
  gifBytes = encodeGif(fps, colors);
  if (gifBytes <= gifMax) {
    if (i > 0) console.log(`demo.gif re-encoded at ${fps} fps, ${colors} colours to fit --gif-max-mb`);
    break;
  }
  if (i === steps.length - 1) console.log(`demo.gif is still ${(gifBytes / 1e6).toFixed(2)} MB at ${fps} fps, ${colors} colours (over --gif-max-mb)`);
}
if (!process.env.KEEP_DEMO_WORK) rmSync(work, { recursive: true, force: true });
else console.log(`kept ${work}`);
const where = flag("--out") ? docs : "docs";
console.log(`wrote ${where}/demo.mp4, ${where}/demo.gif (${duration.toFixed(1)} s, ${(gifBytes / 1e6).toFixed(2)} MB GIF) and ${Object.keys(images).length} camera views in ${((performance.now() - wall0) / 1000).toFixed(1)} s`);
process.exit(score.success ? 0 : 1);
