// One test per simulation rule. Run with: npm test (Node >= 23.6 for .ts tests)
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { World, SimError } from "../src/sim/world.ts";

let w: World;
before(async () => {
  w = await World.create();
});

async function rejects(p: Promise<unknown>, code: string): Promise<SimError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof SimError, `expected SimError, got ${e}`);
    assert.equal(e.code, code, e.message);
    return e;
  }
  assert.fail(`expected ${code}`);
}

test("unreachable targets are refused with a reason and the closest reachable point", async () => {
  w.reset(0);
  const e = await rejects(w.moveArmTo(0.45, 0, 0.05, 0), "unreachable");
  assert.match(e.message, /too far/);
  const [x, y, z] = e.details.closest_reachable as number[];
  await w.moveArmTo(x, y, z, 0); // the suggested point must itself be reachable
  // from this low, far pose the IK once accepted a tilted gripper for a high target
  const high = await rejects(w.moveArmTo(0.18, 0, 0.2, 0), "unreachable");
  assert.match(high.message, /too high/);
});

test("the same seed and the same calls reproduce the same world", async () => {
  const run = async () => {
    w.reset(7);
    w.spawnObject({ shape: "box", color: "red" });
    w.spawnObject({ shape: "cylinder", color: "blue" });
    await w.settle();
    const red = w.objectPose("red_1").pos;
    await w.gripper("width", 0.045);
    await w.moveArmTo(red[0], red[1], 0.06, 0);
    await w.wait(0.3);
    return JSON.stringify({ s: w.state(), t: w.data.time });
  };
  assert.equal(await run(), await run());
});

test("a motion that drives the arm into an object stops with a collision error", async () => {
  w.reset(0);
  w.spawnObject({ shape: "box", color: "red", x: 0.2, y: 0, size: [0.05, 0.05, 0.06] });
  await w.settle();
  const e = await rejects(w.moveArmTo(0.2, 0, 0.03, 90, { path: "linear" }), "collision");
  assert.match(e.message, /red_1/);
  assert.equal(w.metrics.collisions, 1);
});

test("spawning an object on top of another at rest height is refused", () => {
  w.reset(0);
  w.spawnObject({ shape: "box", color: "red", x: 0.18, y: 0.05 });
  assert.throws(() => w.spawnObject({ shape: "box", color: "blue", x: 0.185, y: 0.05 }), (e: SimError) => e.code === "collision");
});
