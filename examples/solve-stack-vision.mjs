#!/usr/bin/env node
// A pixels-only scripted reference for the stack task in camera mode
// (start_task observe:"camera"): object poses are never read from the server.
//
//   node examples/solve-stack-vision.mjs [--seeds 0-19] [--size 1280x960] [--server "node dist/cli.js"]
//                                         [--json out.json] [--overlay first-seed.png]
//
// Per seed, on one camera-mode server:
//   1. reset_scene(seed) + set_joints park + overhead image  -> empty-plate reference
//   2. start_task(stack, seed, observe camera) + park + overhead image
//   3. background subtraction -> connected components -> hue match to the two
//      named colours -> pixel centres projected through the published pinhole
//      model onto the block-top plane -> minimum-area rectangle: yaw from its
//      axes, centre from the edges facing away from the camera (the near edges
//      also show a sliver of side face)
//   4. pick, place, check_task (which ends the episode)
// Ground truth comes afterwards from a separate state-mode server, only to
// measure localisation error. Needs Chrome/Chromium for camera renders.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { caller, serverEnv } from "./solve-stack.mjs";
import { decodePng, encodePng } from "./lib/png.mjs";
import { components, foreground, hsv, hueDistance, meanHue, minAreaRect, pinhole } from "./lib/vision.mjs";

/** Hue of each block colour name, from the scene palette (COLORS in src/sim/scene.ts). */
const PALETTE = { red: [0.78, 0.16, 0.12], orange: [0.93, 0.47, 0.1], yellow: [0.95, 0.77, 0.12], green: [0.22, 0.6, 0.28], blue: [0.16, 0.36, 0.78], purple: [0.52, 0.27, 0.66] };
const HUE = Object.fromEntries(Object.entries(PALETTE).map(([k, [r, g, b]]) => [k, hsv(r * 255, g * 255, b * 255)[0]]));

const wrap90 = (deg) => ((((deg + 45) % 90) + 90) % 90) - 45;

async function overhead(call, size) {
  const { res } = await call("get_camera_view", { camera: "overhead", width: size[0], height: size[1], annotate: false });
  return decodePng(Buffer.from(res.content.find((c) => c.type === "image").data, "base64"));
}

/**
 * Locate blocks (by colour) in an overhead image against an empty-plate reference.
 * Returns { [id]: { x, y, yaw_deg, pixels } } or throws if a block is not found.
 */
export function locate(img, ref, cam, blocks) {
  const pin = pinhole(cam, img.width, img.height);
  // blobs at least 30% of a block's expected top-face area in this image
  const minArea = Math.min(...blocks.map((b) => 0.3 * ((b.size_m[0] * pin.f) / (cam.pos[2] - b.size_m[2])) ** 2));
  const comps = components(foreground(img, ref), img.width, img.height, minArea).slice(0, 6);
  if (comps.length < blocks.length) throw new Error(`found ${comps.length} block-sized blobs, expected ${blocks.length}`);
  comps.forEach((c) => (c.hue = meanHue(img, c.pixels)));
  // the one-to-one assignment of named colours to blobs with the smallest total hue gap
  // (the warm work lamp shifts rendered hues, so the nearest palette hue alone is not enough)
  let best = null;
  const assign = (i, used, cost, picks) => {
    if (i === blocks.length) {
      if (!best || cost < best.cost) best = { cost, picks: picks.slice() };
      return;
    }
    for (const c of comps) {
      if (used.has(c)) continue;
      used.add(c);
      picks.push(c);
      assign(i + 1, used, cost + hueDistance(HUE[blocks[i].color] ?? 0, c.hue), picks);
      picks.pop();
      used.delete(c);
    }
  };
  assign(0, new Set(), 0, []);
  const out = {};
  for (const [i, b] of blocks.entries()) {
    const c = best.picks[i], d = hueDistance(HUE[b.color] ?? 0, c.hue);
    const top = b.size_m[2];
    const pts = c.pixels.map((p) => pin.toPlane((p % img.width) + 0.5, Math.floor(p / img.width) + 0.5, top));
    const rect = minAreaRect(pts);
    const half = (0.5 * (cam.pos[2] - top)) / pin.f; // half a pixel on the plane: centres sit inside the true edge
    const nadir = [cam.pos[0], cam.pos[1]];
    const c2 = [0, 1].map((i) => {
      const [lo, hi] = [rect.lo[i] - half, rect.hi[i] + half];
      const s = b.size_m[i];
      if (hi - lo <= s) return (lo + hi) / 2;
      const towardCamera = nadir[0] * rect.axes[i][0] + nadir[1] * rect.axes[i][1] - (lo + hi) / 2;
      return towardCamera > 0 ? lo + s / 2 : hi - s / 2; // keep the far edge, drop the side-face sliver
    });
    const [e1, e2] = rect.axes;
    out[b.id] = {
      x: c2[0] * e1[0] + c2[1] * e2[0],
      y: c2[0] * e1[1] + c2[1] * e2[1],
      yaw_deg: wrap90((Math.atan2(e1[1], e1[0]) * 180) / Math.PI),
      pixels: c.pixels.length,
      hue_gap_deg: Math.round(d),
    };
  }
  return out;
}

/** The overhead frame with rejected pixels dimmed and each estimated block top outlined. */
export function overlay(img, ref, cam, blocks, seen) {
  const out = { width: img.width, height: img.height, data: Uint8Array.from(img.data) };
  const mask = foreground(img, ref);
  for (let i = 0; i < mask.length; i++) if (!mask[i]) for (let c = 0; c < 3; c++) out.data[4 * i + c] *= 0.4;
  const dot = (u, v) => {
    u = Math.round(u);
    v = Math.round(v);
    if (u >= 0 && v >= 0 && u < img.width && v < img.height) out.data.set([255, 255, 255, 255], 4 * (v * img.width + u));
  };
  const line = (a, b) => {
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]));
    for (let i = 0; i <= n; i++) dot(a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n);
  };
  const pin = pinhole(cam, img.width, img.height);
  for (const b of blocks) {
    const s = seen[b.id], c = Math.cos((s.yaw_deg * Math.PI) / 180), sn = Math.sin((s.yaw_deg * Math.PI) / 180), h = b.size_m[0] / 2;
    const at = (dx, dy) => pin.project([s.x + dx * c - dy * sn, s.y + dx * sn + dy * c, b.size_m[2]]);
    const q = [at(-h, -h), at(h, -h), at(h, h), at(-h, h)];
    q.forEach((p, i) => line(p, q[(i + 1) % 4]));
    line(at(-0.004, 0), at(0.004, 0));
    line(at(0, -0.004), at(0, 0.004));
  }
  return out;
}

/** One camera-mode episode. Returns the check_task result and what vision saw. */
export async function solveStackVision(client, { seed = 3, size = [1280, 960], log = console.log, keepFrames = false } = {}) {
  const call = caller(client, log);
  await call("reset_scene", { seed });
  await call("set_joints", { preset: "park" });
  const ref = await overhead(call, size);

  const { body: task } = await call("start_task", { task_id: "stack", seed, observe: "camera" });
  const [, topId, baseId] = /Stack block "(\w+)" on top of block "(\w+)"/.exec(task.instruction);
  const blocks = task.state.objects; // id, shape, color, size_m, held: no poses in camera mode
  await call("set_joints", { preset: "park" });
  const img = await overhead(call, size);
  let seen;
  try {
    seen = locate(img, ref, task.cameras.overhead, blocks);
  } catch (e) {
    log(`vision: ${e.message}`);
    const { body: score } = await call("check_task");
    return { score, seen: null, calls: score.metrics.tool_calls + 1 };
  }
  const frames = keepFrames ? { img, ref, cam: task.cameras.overhead, blocks } : undefined;
  const top = { ...seen[topId], ...blocks.find((b) => b.id === topId) };
  const base = { ...seen[baseId], ...blocks.find((b) => b.id === baseId) };
  log(`vision: ${topId} at (${top.x.toFixed(4)}, ${top.y.toFixed(4)}) yaw ${top.yaw_deg.toFixed(1)}; ${baseId} at (${base.x.toFixed(4)}, ${base.y.toFixed(4)}) yaw ${base.yaw_deg.toFixed(1)}`);

  const clearZ = 0.075;
  const width = Math.round((top.size_m[1] + 0.016) * 1000) / 1000;
  await call("gripper", { action: "open", width });
  await call("move_arm_to", { x: top.x, y: top.y, z: clearZ, yaw_deg: top.yaw_deg });
  await call("move_arm_to", { x: top.x, y: top.y, z: Math.max(0.016, top.size_m[2] / 2), yaw_deg: top.yaw_deg, speed: 0.06 });
  const { body: grip } = await call("gripper", { action: "close" });
  if (grip.holding === topId) {
    await call("move_arm_to", { x: top.x, y: top.y, z: clearZ, yaw_deg: top.yaw_deg });
    // the base rests on the plate, so its top is at its height; the grasp point goes to the top block's centre
    const placeZ = base.size_m[2] + top.size_m[2] / 2 + 0.003;
    await call("move_arm_to", { x: base.x, y: base.y, z: clearZ, yaw_deg: base.yaw_deg });
    await call("move_arm_to", { x: base.x, y: base.y, z: placeZ, yaw_deg: base.yaw_deg, speed: 0.05 });
    await call("gripper", { action: "open", width });
    // lift clear; near the edge of the reach band, take the nearest reachable point the error suggests
    await call("move_arm_to", { x: base.x, y: base.y, z: clearZ, yaw_deg: base.yaw_deg }).catch((e) => {
      const p = e.body?.closest_reachable;
      if (!p) throw e;
      return call("move_arm_to", { x: p[0], y: p[1], z: p[2], yaw_deg: base.yaw_deg });
    });
    await call("move_arm_to", { x: 0.1, y: 0.15, z: 0.085 });
    await call("wait", { seconds: 0.5 });
  } else log(`vision: grasp missed (holding ${grip.holding})`);
  const { body: score } = await call("check_task");
  return { score, seen, calls: score.metrics.tool_calls + 1, frames };
}

/** Wilson score interval for k successes out of n (95%). */
export function wilson(k, n, z = 1.96) {
  const p = k / n, z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** nearest-rank quantile */
const quantile = (xs, q) => {
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};

function connect(serverCmd, name) {
  const [cmd, ...args] = serverCmd.split(" ");
  const client = new Client({ name, version: "1.0.0" });
  return client.connect(new StdioClientTransport({ command: cmd, args, env: serverEnv(), stderr: "ignore" })).then(() => client);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const arg = (name, dflt) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : dflt;
  };
  const range = arg("--seeds", "3").split("-").map(Number);
  const seeds = Array.from({ length: (range[1] ?? range[0]) - range[0] + 1 }, (_, i) => range[0] + i);
  const size = arg("--size", "1280x960").split("x").map(Number);
  const server = arg("--server", `node ${join(root, "dist", "cli.js")} --port 0`);
  const quiet = seeds.length > 1;
  const overlayFile = arg("--overlay");

  const t0 = performance.now();
  const cam = await connect(server, "solve-stack-vision");
  const runs = [];
  for (const seed of seeds) {
    const t = performance.now();
    const keepFrames = !!overlayFile && seed === seeds[0];
    const { score, seen, calls, frames } = await solveStackVision(cam, { seed, size, log: quiet ? () => {} : console.log, keepFrames });
    if (frames && seen) writeFileSync(overlayFile, encodePng(overlay(frames.img, frames.ref, frames.cam, frames.blocks, seen)));
    runs.push({ seed, success: score.success, score: score.score, calls, wall_s: (performance.now() - t) / 1000, seen, check: score });
    if (quiet) console.log(`seed ${seed}: ${score.success ? "success" : "fail"} score ${score.score} (${calls} calls, ${((performance.now() - t) / 1000).toFixed(1)} s)`);
  }
  await cam.close();
  const episodesWall = (performance.now() - t0) / 1000;

  // Ground truth, only now and from a separate state-mode server.
  const gt = await connect(server, "solve-stack-vision-truth");
  const call = caller(gt, () => {});
  const locErr = [], yawErr = [];
  for (const r of runs) {
    const { body } = await call("start_task", { task_id: "stack", seed: r.seed });
    r.truth = Object.fromEntries(body.state.objects.map((o) => [o.id, { x: o.pos[0], y: o.pos[1], yaw_deg: o.yaw_deg }]));
    if (!r.seen) continue;
    r.error = {};
    for (const [id, t] of Object.entries(r.truth)) {
      const s = r.seen[id];
      const mm = Math.hypot(s.x - t.x, s.y - t.y) * 1000, deg = Math.abs(wrap90(s.yaw_deg - t.yaw_deg));
      r.error[id] = { mm: +mm.toFixed(2), yaw_deg: +deg.toFixed(2) };
      locErr.push(mm);
      yawErr.push(deg);
    }
  }
  await gt.close();

  const k = runs.filter((r) => r.success).length, n = runs.length;
  const stat = (xs) => (xs.length ? { median: +quantile(xs, 0.5).toFixed(2), p90: +quantile(xs, 0.9).toFixed(2), max: +Math.max(...xs).toFixed(2), n: xs.length } : null);
  const summary = {
    task: "stack",
    observe: "camera",
    seeds: `${seeds[0]}-${seeds[seeds.length - 1]}`,
    image: `${size[0]}x${size[1]}`,
    success: `${k}/${n}`,
    wilson95: wilson(k, n).map((v) => +v.toFixed(3)),
    localisation_mm: stat(locErr),
    yaw_error_deg: stat(yawErr),
    blocks_not_found: runs.filter((r) => !r.seen).length,
    median_calls: quantile(runs.map((r) => r.calls), 0.5),
    wall_s: { episodes: +episodesWall.toFixed(1), per_episode_median: +quantile(runs.map((r) => r.wall_s), 0.5).toFixed(2), total_with_truth: +((performance.now() - t0) / 1000).toFixed(1) },
  };
  if (!quiet) console.log(JSON.stringify(runs[0].check, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  const out = arg("--json");
  if (out) writeFileSync(out, JSON.stringify({ summary, runs: runs.map(({ check, ...r }) => ({ ...r, criteria: check.criteria, metrics: check.metrics })) }, null, 2) + "\n");
  process.exit(k === n ? 0 : 1);
}
