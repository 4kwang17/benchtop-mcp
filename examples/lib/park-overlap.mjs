#!/usr/bin/env node
// Measures how much of the overhead camera's view of the reachable plate the
// arm covers at the home pose and after set_joints preset "park". Used for
// docs/features/honest-tasks.md. Projection uses the camera model that
// start_task publishes in camera mode; geometry comes from the in-process world.
//
//   node examples/lib/park-overlap.mjs [--size 640x480]
//
// Reachable plate annulus: r 0.06-0.27 m from the base axis, within +/-110 deg
// of +X, on the plate (z = 0) and on the 30 mm block-top plane (z = 0.03).
// Arm footprints, from loosest to tightest:
//   box_all    one image box around every moving-link geom's xpos +/- rbound
//   boxes      union of per-geom boxes (xpos +/- rbound)
//   silhouette the visual meshes' triangles, rasterised
// The fixed base link is reported separately: it never moves.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBenchtop } from "../../dist/server.js";
import { pinhole } from "./vision.mjs";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const [W, H] = arg("--size", "640x480").split("x").map(Number);
const out = mkdtempSync(join(tmpdir(), "benchtop-park-"));
const app = createBenchtop({ port: 0, open: false, outDir: out });
const [ct, st] = InMemoryTransport.createLinkedPair();
await app.server.connect(st);
const client = new Client({ name: "park-overlap", version: "1" });
await client.connect(ct);
const w = await app.ready;
const call = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content.find((c) => c.type === "text").text);

const task = await call("start_task", { task_id: "stack", seed: 0, observe: "camera" });
const cam = task.cameras.overhead;
const pin = pinhole(cam, W, H);

function annulus(z) {
  const m = new Uint8Array(W * H);
  for (let v = 0; v < H; v++)
    for (let u = 0; u < W; u++) {
      const [x, y] = pin.toPlane(u + 0.5, v + 0.5, z);
      const r = Math.hypot(x, y), a = (Math.atan2(y, x) * 180) / Math.PI;
      if (r >= 0.06 && r <= 0.27 && Math.abs(a) <= 110) m[v * W + u] = 1;
    }
  return m;
}
const fill = (m, u0, u1, v0, v1) => {
  for (let v = Math.max(0, Math.floor(v0)); v < Math.min(H, Math.ceil(v1)); v++)
    for (let u = Math.max(0, Math.floor(u0)); u < Math.min(W, Math.ceil(u1)); u++) m[v * W + u] = 1;
};
function geomBox(g) {
  const c = [0, 1, 2].map((i) => w.data.geom_xpos[3 * g + i]), r = w.model.geom_rbound[g];
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const [u, v] = pin.project([c[0] + sx * r, c[1] + sy * r, c[2] + sz * r]);
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  return [u0, u1, v0, v1];
}
function boxes(geoms) {
  const m = new Uint8Array(W * H);
  for (const g of geoms) fill(m, ...geomBox(g));
  return m;
}
function boxAll(geoms) {
  const b = geoms.map(geomBox), m = new Uint8Array(W * H);
  fill(m, Math.min(...b.map((x) => x[0])), Math.max(...b.map((x) => x[1])), Math.min(...b.map((x) => x[2])), Math.max(...b.map((x) => x[3])));
  return m;
}
function silhouette(geoms) {
  const m = new Uint8Array(W * H), M = w.model, D = w.data;
  const edge = (p, q, x, y) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
  for (const g of geoms) {
    if (M.geom_type[g] !== 7 || M.geom_group[g] > 2) continue; // visual meshes only
    const mesh = M.geom_dataid[g], va = M.mesh_vertadr[mesh], vn = M.mesh_vertnum[mesh], fa = M.mesh_faceadr[mesh], fn = M.mesh_facenum[mesh];
    const X = D.geom_xmat.subarray(9 * g, 9 * g + 9), P = D.geom_xpos.subarray(3 * g, 3 * g + 3);
    const pts = [];
    for (let i = 0; i < vn; i++) {
      const v = [0, 1, 2].map((k) => M.mesh_vert[3 * (va + i) + k]);
      pts.push(pin.project([0, 1, 2].map((r) => P[r] + X[3 * r] * v[0] + X[3 * r + 1] * v[1] + X[3 * r + 2] * v[2])));
    }
    for (let j = 0; j < fn; j++) {
      const [a, b, c] = [0, 1, 2].map((k) => pts[M.mesh_face[3 * (fa + j) + k]]);
      if (Math.abs(edge(a, b, c[0], c[1])) < 1e-12) continue;
      const u0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), u1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
      const v0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), v1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
      for (let v = v0; v <= v1; v++)
        for (let u = u0; u <= u1; u++) {
          const x = u + 0.5, y = v + 0.5, e0 = edge(b, c, x, y), e1 = edge(c, a, x, y), e2 = edge(a, b, x, y);
          if ((e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0)) m[v * W + u] = 1;
        }
    }
  }
  return m;
}
const overlap = (a, b) => a.reduce((n, x, i) => n + (x & b[i]), 0);
const count = (a) => a.reduce((n, x) => n + x, 0);

const ann = { z0: annulus(0), z03: annulus(0.03) };
const moving = [], base = [];
for (let g = 0; g < w.model.ngeom; g++) {
  const r = w.geomRole(g);
  if (r.kind === "robot") (r.link === "Base" ? base : moving).push(g);
}
const measure = () => {
  const res = {};
  for (const [name, m] of Object.entries({ box_all: boxAll(moving), boxes: boxes(moving), silhouette: silhouette(moving), base_link_boxes: boxes(base), base_link_silhouette: silhouette(base) }))
    res[name] = { z0: overlap(m, ann.z0), z03: overlap(m, ann.z03) };
  return res;
};
const report = { image: `${W}x${H}`, camera: { pos: cam.pos, fovy_deg: cam.fovy_deg }, annulus_px: { z0: count(ann.z0), z03: count(ann.z03) }, overlap_px: {} };
report.overlap_px.home = measure();
const park = await call("set_joints", { preset: "park" });
report.park_tcp = park.tcp;
report.overlap_px.park = measure();
console.log(JSON.stringify(report, null, 2));
await client.close();
await app.shutdown();
rmSync(out, { recursive: true, force: true });
