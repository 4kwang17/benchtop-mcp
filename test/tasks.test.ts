// Task-scoring rules over the MCP tool surface (in-process server, SDK client).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createBenchtop } from "../src/server.ts";
import { solveStack } from "../examples/solve-stack.mjs";

const out = mkdtempSync(join(tmpdir(), "benchtop-tasks-"));
const apps: { shutdown(): Promise<void> }[] = [];
after(async () => {
  for (const a of apps) await a.shutdown();
  rmSync(out, { recursive: true, force: true });
});

/** A fresh server (its own task history) with a connected client. */
async function boot() {
  const app = createBenchtop({ port: 0, open: false, outDir: out });
  apps.push(app);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await app.server.connect(st);
  const client = new Client({ name: "tasks-test", version: "1" });
  await client.connect(ct);
  const world = await app.ready;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { type: string; text?: string }[]).find((c) => c.type === "text")!.text!;
    return { ok: !r.isError, text, body: JSON.parse(text) };
  };
  return { call, world, app, client };
}

test("pick_place respawn in zone is not success", async () => {
  const { call, world } = await boot();
  const s = await call("start_task", { task_id: "pick_place", seed: 1 });
  const blk = s.body.state.objects[0];
  const zone = s.body.state.fixtures.find((f: { id: string }) => f.id === "zone_A");
  const respawn = { shape: "box" as const, color: blk.color, x: zone.pos[0], y: zone.pos[1], id: blk.id };
  const rm = await call("remove_object", { id: blk.id });
  const sp = await call("spawn_object", respawn);
  const c = await call("check_task");
  assert.equal(c.body.success, false, c.text);
  assert.equal(c.body.score, 0.175); // distance partial credit, rounded to 3 decimals
  assert.equal(rm.body.error, "task_active");
  assert.equal(sp.body.error, "task_active");
  // bypass the tool guard: a new block under the old id is not the task's block
  world.removeObject(blk.id);
  world.spawnObject(respawn);
  await world.settle();
  const again = await call("check_task");
  assert.equal(again.body.success, false, again.text);
});

test("sort with every block removed is not success", async () => {
  const { call, world } = await boot();
  const s = await call("start_task", { task_id: "sort_by_colour", seed: 1 });
  const ids: string[] = s.body.state.objects.map((o: { id: string }) => o.id);
  const refused = [];
  for (const id of ids) refused.push((await call("remove_object", { id })).body.error);
  // bypass the tool guard: scoring itself must not pass with the blocks gone
  for (const id of ids) if (world.objects.has(id)) world.removeObject(id);
  const c = await call("check_task");
  assert.equal(c.body.success, false, c.text);
  assert.equal(c.body.score, 0);
  assert.deepEqual(refused, ids.map(() => "task_active"));
});

test("wall_transfer partial score is rounded", async () => {
  // claude-haiku-5-5's wall_transfer seed 2 calls (eval harness, Node 26.15): the block ends in zone_B
  // after one wall collision, which scored 0.75 * 0.8 = 0.6000000000000001 before rounding
  const { call } = await boot();
  await call("start_task", { task_id: "wall_transfer", seed: 2 });
  const steps: [string, Record<string, unknown>][] = [
    ["gripper", { action: "open", width: 0.05 }],
    ["move_arm_to", { x: 0.173, y: -0.123, z: 0.07, yaw_deg: -5 }],
    ["move_arm_to", { x: 0.173, y: -0.123, z: 0.015, yaw_deg: -5 }],
    ["gripper", { action: "close" }],
    ["move_arm_to", { x: 0.173, y: -0.123, z: 0.09, yaw_deg: -5 }],
    ["move_arm_to", { x: 0.176, y: 0.102, z: 0.09, yaw_deg: 0, path: "joint" }],
    ["move_arm_to", { x: 0.213, y: -0.022, z: 0.075, yaw_deg: -5, path: "linear" }],
    ["move_arm_to", { x: 0.176, y: 0.102, z: 0.075, yaw_deg: 0, path: "linear" }],
    ["move_arm_to", { x: 0.176, y: 0.102, z: 0.015, yaw_deg: 0, path: "linear" }],
    ["gripper", { action: "open", width: 0.05 }],
    ["wait", { seconds: 1 }],
    ["move_arm_to", { x: 0.176, y: 0.102, z: 0.075, yaw_deg: 0, path: "linear" }],
  ];
  for (const [name, args] of steps) await call(name, args);
  const c = await call("check_task");
  assert.equal(c.body.success, false, c.text);
  assert.equal(c.body.score, 0.6, c.text);
});

test("solve-stack retreat out of reach on stack seeds 13 and 18", async () => {
  // examples/solve-stack.mjs lifted to z 0.09 above the base after release; for a base
  // ~0.21 m out that is beyond the top-down reach at that height (0.13-0.20 m)
  const { client } = await boot();
  for (const seed of [13, 18]) {
    const { score } = await solveStack(client, { seed, log: () => {} });
    assert.equal(score.success, true, `seed ${seed}: ${JSON.stringify(score)}`);
  }
});

/** Every (x, y) number pair in a tool output, skipping the arm's own tcp (proprioception). */
function xyPairs(v: unknown, out: [number, number][] = [], key = ""): [number, number][] {
  if (key === "tcp") return out;
  if (typeof v === "string") {
    const n = (v.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
    for (let i = 0; i + 1 < n.length; i++) out.push([n[i], n[i + 1]]);
  } else if (Array.isArray(v)) {
    if (v.every((x) => typeof x === "number")) for (let i = 0; i + 1 < v.length; i++) out.push([v[i], v[i + 1]]);
    else v.forEach((x) => xyPairs(x, out));
  } else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.x === "number" && typeof o.y === "number") out.push([o.x, o.y]);
    for (const [k, x] of Object.entries(o)) xyPairs(x, out, k);
  }
  return out;
}

test("camera mode reveals no object pose before check_task", { timeout: 120000 }, async () => {
  const { call, world, app } = await boot();
  const annotate: boolean[] = [];
  const render = app.hub.render.bind(app.hub);
  app.hub.render = (req, ms) => (annotate.push(req.annotate), render(req, ms));
  for (const task of ["pick_place", "stack", "sort_by_colour", "wall_transfer"]) {
    const s = await call("start_task", { task_id: task, seed: 0, observe: "camera" });
    const truth = [...world.objects.keys()].map((id) => world.objectPose(id).pos);
    const g = await call("get_state");
    // (a) object entries carry no pose; (b) contacts carry no positions
    for (const o of [...s.body.state.objects, ...g.body.objects]) assert.deepEqual(Object.keys(o).sort(), ["color", "held", "id", "shape", "size_m"], task);
    for (const c of [...s.body.state.contacts, ...g.body.contacts]) assert.deepEqual(Object.keys(c).sort(), ["force_n", "pair"], task);
    // (e) no scene edits
    assert.equal((await call("spawn_object", { shape: "box", color: "red" })).body.error, "task_active");
    assert.equal((await call("remove_object", { id: s.body.state.objects[0].id })).body.error, "task_active");
    // (c) closed jaws driven down onto a block: a collision error without the contact point
    const grip = await call("gripper", { action: "close" });
    await call("move_arm_to", { x: truth[0][0], y: truth[0][1], z: 0.07 });
    const hit = await call("move_arm_to", { x: truth[0][0], y: truth[0][1], z: 0.02, path: "linear" });
    assert.equal(hit.body.error, "collision", `${task}: ${hit.text}`);
    assert.doesNotMatch(hit.body.message, /at \(/);
    // (d) no (x, y) pair in these outputs lies within 1 mm of a true object centre
    for (const [x, y] of xyPairs([s.body, g.body, grip.body, hit.body]))
      for (const p of truth) assert.ok(Math.hypot(x - p[0], y - p[1]) >= 0.001, `${task}: (${x}, ${y}) is an object centre`);
    // camera renders are never annotated
    const view = await call("get_camera_view", { camera: "overhead", width: 64, height: 64, annotate: true });
    assert.equal(view.body.annotate, false);
    // (f) the first check_task ends the episode
    const first = await call("check_task");
    assert.equal(first.body.metrics.observe, "camera");
    assert.equal((await call("wait", { seconds: 0.1 })).body.error, "episode_over");
    assert.equal((await call("check_task")).text, first.text);
  }
  assert.ok(annotate.length === 4 && annotate.every((a) => a === false));
  // (g) a state-mode episode of the same layout earlier in this server contaminates the camera-mode one
  const fresh = await boot();
  const st = await fresh.call("start_task", { task_id: "stack", seed: 0 });
  assert.equal(st.body.cameras, undefined);
  await fresh.call("start_task", { task_id: "stack", seed: 0, observe: "camera" });
  const c = await fresh.call("check_task");
  assert.equal(c.body.metrics.contaminated, true);
  assert.equal(c.body.success, false);
});
