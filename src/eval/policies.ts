// Scripted reference policies for the four tasks: top-down pick and place
// planned from the poses in start_task's state, sent as ordinary MCP tool
// calls. They are the `--agent scripted` row of a scorecard. They read exact
// object poses, so they only work in observe: "state" mode.

/** Calls a tool and returns the parsed JSON body; tool errors are thrown. */
export type Call = (name: string, args?: Record<string, unknown>) => Promise<any>;

interface Obj {
  id: string;
  color: string;
  pos: number[];
  yaw_deg: number;
  size_m: number[];
}

interface Fixture {
  id: string;
  kind: string;
  pos: number[];
  yaw_deg: number;
  size_m: number[];
}

/** Grasp point height for moving above blocks and over 20 mm tray walls. */
const CLEAR_Z = 0.075;
/** Carry height over the 35 mm wall: the held block's bottom is then 60 mm up. */
const WALL_CLEAR_Z = 0.075;

/** A cube's yaw is only defined modulo 90 deg; grip with the equivalent closest to 0. */
export const gripYaw = (deg: number) => Math.round(((((deg + 45) % 90) + 90) % 90) - 45);

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined) throw new Error(`scripted policy: ${what} not found (the scripted policies need observe: "state")`);
  return v;
}

async function pick(call: Call, o: Obj): Promise<number> {
  if (!Array.isArray(o.pos)) throw new Error(`scripted policy: no pose for ${o.id} (the scripted policies need observe: "state")`);
  const yaw = gripYaw(o.yaw_deg);
  const width = Math.round((o.size_m[1] + 0.016) * 1000) / 1000;
  await call("gripper", { action: "open", width });
  await call("move_arm_to", { x: o.pos[0], y: o.pos[1], z: CLEAR_Z, yaw_deg: yaw });
  await call("move_arm_to", { x: o.pos[0], y: o.pos[1], z: Math.max(0.016, o.pos[2]), yaw_deg: yaw, speed: 0.06 });
  const grip = await call("gripper", { action: "close" });
  if (grip.holding !== o.id) throw new Error(`expected to hold ${o.id}, holding ${grip.holding}`);
  return width;
}

async function placeAt(call: Call, x: number, y: number, z: number, yaw: number, width: number, carryZ = CLEAR_Z) {
  await call("move_arm_to", { x, y, z: carryZ, yaw_deg: yaw });
  await call("move_arm_to", { x, y, z, yaw_deg: yaw, speed: 0.05 });
  await call("gripper", { action: "open", width });
  await call("move_arm_to", { x, y, z: carryZ, yaw_deg: yaw });
}

async function lift(call: Call, o: Obj, z: number) {
  await call("move_arm_to", { x: o.pos[0], y: o.pos[1], z, yaw_deg: gripYaw(o.yaw_deg) });
}

type Policy = (call: Call, start: any) => Promise<void>;

const fixture = (start: any, id: string): Fixture => need((start.state.fixtures as Fixture[]).find((f) => f.id === id), `fixture ${id}`);
const object = (start: any, id: string): Obj => need((start.state.objects as Obj[]).find((o) => o.id === id), `object ${id}`);

export const POLICIES: Record<string, Policy> = {
  async stack(call, start) {
    const [, topId, baseId] = need(/Stack block "(\w+)" on top of block "(\w+)"/.exec(start.instruction) ?? undefined, "block ids in the instruction");
    const top = object(start, topId), base = object(start, baseId);
    const width = await pick(call, top);
    await lift(call, top, CLEAR_Z);
    // the grasp point sits at the top block's centre once it rests on the base
    const z = base.pos[2] + base.size_m[2] / 2 + top.size_m[2] / 2 + 0.003;
    await placeAt(call, base.pos[0], base.pos[1], z, gripYaw(base.yaw_deg), width);
  },

  async pick_place(call, start) {
    const block = need((start.state.objects as Obj[])[0], "the block");
    const zone = fixture(start, "zone_A");
    const width = await pick(call, block);
    await lift(call, block, CLEAR_Z);
    await placeAt(call, zone.pos[0], zone.pos[1], block.size_m[2] / 2 + 0.003, gripYaw(block.yaw_deg), width);
  },

  async wall_transfer(call, start) {
    const block = need((start.state.objects as Obj[])[0], "the block");
    const zone = fixture(start, "zone_B");
    const width = await pick(call, block);
    await lift(call, block, WALL_CLEAR_Z);
    await placeAt(call, zone.pos[0], zone.pos[1], block.size_m[2] / 2 + 0.003, gripYaw(block.yaw_deg), width, WALL_CLEAR_Z);
  },

  async sort_by_colour(call, start) {
    const blocks = (start.state.objects as Obj[]).slice().sort((a, b) => Math.hypot(a.pos[0], a.pos[1]) - Math.hypot(b.pos[0], b.pos[1]));
    for (const b of blocks) {
      const bin = fixture(start, `bin_${b.color}`);
      const width = await pick(call, b);
      await lift(call, b, CLEAR_Z);
      // release with the block bottom 15 mm above the 20 mm tray wall top
      await placeAt(call, bin.pos[0], bin.pos[1], 0.05, gripYaw(b.yaw_deg), width);
    }
  },
};

/**
 * Run the scripted episode: start_task, the task's policy, a short settle and
 * check_task. A policy error (e.g. a failed grasp) ends the attempt early; the
 * episode still ends with check_task, as an agent's would.
 */
export async function runScripted(call: Call, task: string, seed: number, observe: "state" | "camera"): Promise<{ error: string | null }> {
  const policy = POLICIES[task];
  if (!policy) throw new Error(`no scripted policy for task ${task}`);
  const start = await call("start_task", observe === "state" ? { task_id: task, seed } : { task_id: task, seed, observe });
  let error: string | null = null;
  try {
    await policy(call, start);
    await call("wait", { seconds: 0.5 });
  } catch (e) {
    error = (e as Error).message;
  }
  try {
    await call("check_task");
  } catch (e) {
    error ??= (e as Error).message;
  }
  return { error };
}
