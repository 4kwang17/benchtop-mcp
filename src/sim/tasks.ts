// Benchmark tasks: deterministic layouts per seed and rule-based scoring.
// Scoring reads only the objects and fixtures the layout created (recorded at
// start), so editing the scene cannot satisfy a criterion.
import type { World } from "./world.ts";
import { SimError } from "./world.ts";
import type { ObjectSpec } from "./scene.ts";

const RAD = Math.PI / 180;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export interface Criterion {
  name: string;
  pass: boolean;
  detail: string;
}

export interface TaskCheck {
  success: boolean;
  score: number;
  criteria: Criterion[];
}

/** What a task observes through the tools: full state, or camera images only. */
export type Observe = "state" | "camera";

/** The task's own objects, recorded when the layout was made. */
export interface TaskObjects {
  /** object ids in spawn order */
  ids: string[];
  /** the exact spec each id was spawned with: a removed or respawned object no longer matches */
  specs: Map<string, ObjectSpec>;
}

interface TaskDef {
  id: string;
  title: string;
  summary: string;
  setup(world: World): Promise<string>;
  check(world: World, ctx: TaskObjects): TaskCheck;
}

const BLOCK = 0.03;

function polar(r: number, deg: number): [number, number] {
  return [r3(r * Math.cos(deg * RAD)), r3(r * Math.sin(deg * RAD))];
}

function objPos(world: World, id: string) {
  return world.objectPose(id);
}

function onBench(world: World, id: string): boolean {
  const o = world.objects.get(id)!;
  return objPos(world, id).pos[2] < o.size[2] / 2 + 0.006;
}

/** True while the object the layout spawned under this id is still in the scene. */
function present(world: World, ctx: TaskObjects, id: string): boolean {
  return world.objects.get(id) === ctx.specs.get(id);
}

/** A task object is gone: the named criteria fail (others are kept as given) and the score is 0. */
function gone(world: World, ctx: TaskObjects, criteria: (string | Criterion)[], missing: string[]): TaskCheck {
  const detail = `task object ${missing.map((m) => `"${m}"`).join(", ")} is no longer in the scene`;
  const crit = criteria.map((c) => (typeof c === "string" ? { name: c, pass: false, detail } : c));
  return { success: false, score: 0, criteria: [...crit, notHeld(world, ctx.ids)] };
}

function notHeld(world: World, ids: string[]): Criterion {
  const h = world.held && ids.includes(world.held);
  return { name: "released", pass: !h, detail: h ? `"${world.held}" is still in the gripper` : "gripper is not holding a task object" };
}

/** Pick spots with a minimum spacing using the scene RNG. */
function spots(world: World, n: number, minSep: number, rRange: [number, number], angRange: [number, number]): [number, number][] {
  for (let attempt = 0; attempt < 500; attempt++) {
    const out: [number, number][] = [];
    for (let i = 0; i < n; i++) out.push(polar(world.rng.range(rRange[0], rRange[1]), world.rng.range(angRange[0], angRange[1])));
    let ok = true;
    for (let i = 0; i < n && ok; i++) for (let j = i + 1; j < n && ok; j++) if (Math.hypot(out[i][0] - out[j][0], out[i][1] - out[j][1]) < minSep) ok = false;
    if (ok) return out;
  }
  throw new SimError("layout_failed", "could not lay out the task; try another seed");
}

const PALETTE = ["red", "blue", "yellow", "green", "orange", "purple"];

export const TASKS: TaskDef[] = [
  {
    id: "pick_place",
    title: "Pick and place",
    summary: "Move one block into a scribed target zone on the plate.",
    async setup(world) {
      const color = world.rng.pick(PALETTE);
      const [b, z] = spots(world, 2, 0.11, [0.13, 0.23], [-55, 55]);
      const zoneYaw = Math.atan2(z[1], z[0]);
      world.addFixture({ id: "zone_A", kind: "zone", pos: z, size: [0.07, 0.07, 0], yaw: zoneYaw, color: "#2d5fa8", label: "zone A" });
      const blk = world.spawnObject({ shape: "box", color, x: b[0], y: b[1], yaw_deg: world.rng.range(-35, 35), id: `${color}_1` });
      await world.settle();
      return `Pick up block "${blk.id}" and put it down inside target zone "zone_A" (a 70 mm square painted on the plate). Leave it on the plate and open the gripper.`;
    },
    check(world, ctx) {
      const id = ctx.ids[0];
      if (!present(world, ctx, id)) return gone(world, ctx, ["in_zone", "on_plate"], [id]);
      const zone = world.fixtures.get("zone_A")!;
      const p = objPos(world, id).pos;
      const inside = world.insideFixture(p, zone);
      const d = Math.hypot(p[0] - zone.pos[0], p[1] - zone.pos[1]);
      const crit: Criterion[] = [
        { name: "in_zone", pass: inside, detail: `block centre is ${r3(d)} m from the zone centre` },
        { name: "on_plate", pass: onBench(world, id), detail: `block centre z=${r3(p[2])}` },
        notHeld(world, [id]),
      ];
      const success = crit.every((c) => c.pass);
      return { success, score: success ? 1 : r3(Math.max(0, 0.5 * (1 - d / 0.25))), criteria: crit };
    },
  },
  {
    id: "stack",
    title: "Stack two blocks",
    summary: "Put one block squarely on top of another.",
    async setup(world) {
      const [c1, c2] = world.rng.shuffle(PALETTE.slice()).slice(0, 2);
      const [a, b] = spots(world, 2, 0.09, [0.13, 0.23], [-55, 55]);
      const top = world.spawnObject({ shape: "box", color: c1, x: a[0], y: a[1], yaw_deg: world.rng.range(-30, 30), id: `${c1}_1` });
      const base = world.spawnObject({ shape: "box", color: c2, x: b[0], y: b[1], yaw_deg: world.rng.range(-30, 30), id: `${c2}_1` });
      await world.settle();
      return `Stack block "${top.id}" on top of block "${base.id}". Both are ${BLOCK * 1000} mm cubes. The top block must rest on the base block (centres within 9 mm horizontally) with the gripper open.`;
    },
    check(world, ctx) {
      const [topId, baseId] = ctx.ids;
      const missing = ctx.ids.filter((id) => !present(world, ctx, id));
      if (missing.length) return gone(world, ctx, ["aligned", "resting_on_base", "base_on_plate", "upright"], missing);
      const top = objPos(world, topId), base = objPos(world, baseId);
      const off = Math.hypot(top.pos[0] - base.pos[0], top.pos[1] - base.pos[1]);
      const dz = top.pos[2] - base.pos[2];
      const want = (world.objects.get(topId)!.size[2] + world.objects.get(baseId)!.size[2]) / 2;
      const crit: Criterion[] = [
        { name: "aligned", pass: off < 0.009, detail: `horizontal offset ${r3(off * 1000)} mm (limit 9 mm)` },
        { name: "resting_on_base", pass: Math.abs(dz - want) < 0.004, detail: `height above base ${r3(dz * 1000)} mm (expected ${r3(want * 1000)} mm)` },
        { name: "base_on_plate", pass: onBench(world, baseId), detail: `base block z=${r3(base.pos[2])}` },
        { name: "upright", pass: top.tilt < 12 * RAD, detail: `top block tilt ${r3(top.tilt / RAD)} deg` },
        notHeld(world, [topId, baseId]),
      ];
      const success = crit.every((c) => c.pass);
      const partial = 0.5 * Math.max(0, 1 - off / 0.2) * (dz > want - 0.004 ? 1 : 0.5);
      return { success, score: success ? 1 : r3(partial), criteria: crit };
    },
  },
  {
    id: "sort_by_colour",
    title: "Sort blocks by colour",
    summary: "Drop red blocks into the red bin and blue blocks into the blue bin.",
    async setup(world) {
      const flip = world.rng.next() < 0.5;
      const binAng = flip ? [-50, 50] : [50, -50];
      world.addFixture({ id: "bin_red", kind: "bin", pos: polar(0.19, binAng[0]), size: [0.08, 0.08, 0.02], yaw: binAng[0] * RAD, color: "red", label: "red bin" });
      world.addFixture({ id: "bin_blue", kind: "bin", pos: polar(0.19, binAng[1]), size: [0.08, 0.08, 0.02], yaw: binAng[1] * RAD, color: "blue", label: "blue bin" });
      // four slots (two radii x two azimuths) with a little jitter, colours shuffled
      const slots: [number, number][] = [[0.13, -18], [0.13, 18], [0.205, -16], [0.205, 16]];
      const colors = world.rng.shuffle(["red", "red", "blue", "blue"]);
      slots.forEach(([r, a], i) => {
        const p = polar(r + world.rng.range(-0.006, 0.006), a + world.rng.range(-2.5, 2.5));
        world.spawnObject({ shape: "box", color: colors[i], x: p[0], y: p[1], yaw_deg: world.rng.range(-25, 25) });
      });
      await world.settle();
      return 'Put every red block into "bin_red" and every blue block into "bin_blue" (80 mm trays with 20 mm walls). Blocks: ' + [...world.objects.keys()].join(", ") + ". Lift blocks above the tray walls before moving over a tray.";
    },
    check(world, ctx) {
      const crit: Criterion[] = [];
      let good = 0;
      for (const id of ctx.ids) {
        const o = ctx.specs.get(id)!;
        if (!present(world, ctx, id)) {
          crit.push({ name: `${id}_sorted`, pass: false, detail: "no longer in the scene" });
          continue;
        }
        const bin = world.fixtures.get(`bin_${o.color}`)!;
        const p = objPos(world, o.id).pos;
        const inside = world.insideFixture(p, bin, 0.005) && p[2] < 0.05;
        if (inside) good++;
        const where = [...world.fixtures.values()].find((f) => world.insideFixture(p, f));
        crit.push({ name: `${o.id}_sorted`, pass: inside, detail: inside ? `in ${bin.id}` : where ? `in ${where.id} (wrong bin)` : `on the plate at (${r3(p[0])}, ${r3(p[1])})` });
      }
      crit.push(notHeld(world, ctx.ids));
      const success = crit.every((c) => c.pass);
      return { success, score: r3(good / ctx.ids.length), criteria: crit };
    },
  },
  {
    id: "wall_transfer",
    title: "Transfer over a wall",
    summary: "Carry a block over a low wall into a zone without touching the wall.",
    async setup(world) {
      const side = world.rng.next() < 0.5 ? 1 : -1;
      const color = world.rng.pick(PALETTE);
      const r = world.rng.range(0.17, 0.21);
      world.addFixture({ id: "wall_1", kind: "wall", pos: polar(r, 0), size: [0.1, 0.012, 0.035], yaw: 0, color: "brass", label: "wall" });
      world.addFixture({ id: "zone_B", kind: "zone", pos: polar(r, -side * 30), size: [0.07, 0.07, 0], yaw: -side * 30 * RAD, color: "#2d5fa8", label: "zone B" });
      const p = polar(world.rng.range(0.16, 0.22), side * world.rng.range(25, 40));
      const blk = world.spawnObject({ shape: "box", color, x: p[0], y: p[1], yaw_deg: world.rng.range(-20, 20), id: `${color}_1` });
      await world.settle();
      return `Move block "${blk.id}" into "zone_B" on the far side of "wall_1" (35 mm tall). Neither the arm nor the block may touch the wall: carry the block high enough (the block bottom must clear 35 mm).`;
    },
    check(world, ctx) {
      const id = ctx.ids[0];
      const touches = world.metrics.collisions;
      const noCollisions = { name: "no_collisions", pass: touches === 0, detail: `${touches} collision(s) recorded` };
      if (!present(world, ctx, id)) return gone(world, ctx, ["in_zone", noCollisions, "on_plate"], [id]);
      const zone = world.fixtures.get("zone_B")!;
      const p = objPos(world, id).pos;
      const inside = world.insideFixture(p, zone);
      const crit: Criterion[] = [
        { name: "in_zone", pass: inside, detail: `block centre ${r3(Math.hypot(p[0] - zone.pos[0], p[1] - zone.pos[1]))} m from zone centre` },
        noCollisions,
        { name: "on_plate", pass: onBench(world, id), detail: `block centre z=${r3(p[2])}` },
        notHeld(world, [id]),
      ];
      const success = crit.every((c) => c.pass);
      return { success, score: success ? 1 : inside ? r3(Math.max(0, 1 - 0.25 * touches) * 0.8) : 0, criteria: crit };
    },
  },
];

interface Episode {
  id: string;
  title: string;
  seed: number;
  instruction: string;
  observe: Observe;
  startTime: number;
  startCalls: number;
  objects: TaskObjects;
  fixtures: string[];
  /** camera mode: why this episode is not a clean first look at its layout (null = clean) */
  contamination: string | null;
  /** camera mode: the first check_task result, returned again by later calls */
  final: Record<string, unknown> | null;
}

export class TaskRunner {
  current: Episode | null = null;
  /** every start_task this runner (one per server process) has served */
  private history: { id: string; seed: number; observe: Observe }[] = [];

  list() {
    return TASKS.map((t) => ({ id: t.id, title: t.title, summary: t.summary }));
  }

  async start(world: World, id: string, seed: number, callCount: number, observe: Observe = "state") {
    const def = TASKS.find((t) => t.id === id);
    if (!def) throw new SimError("unknown_task", `unknown task "${id}"; available: ${TASKS.map((t) => t.id).join(", ")}`);
    this.current = null;
    world.reset(seed);
    const instruction = await def.setup(world);
    world.observe = observe;
    const ids = [...world.objects.keys()];
    const objects: TaskObjects = { ids, specs: new Map(ids.map((k) => [k, world.objects.get(k)!])) };
    // An earlier episode of the same layout showed it: in state mode through
    // get_state, in camera mode through check_task details or practice runs.
    const prior = this.history.find((h) => h.id === id && h.seed === seed);
    const contamination =
      observe === "camera" && prior
        ? `an earlier ${prior.observe}-mode start_task(${id}, seed ${seed}) ran in this server, so this layout was not seen for the first time; restart the server for a clean camera-mode episode`
        : null;
    this.history.push({ id, seed, observe });
    this.current = { id, title: def.title, seed, instruction, observe, startTime: world.data.time, startCalls: callCount, objects, fixtures: [...world.fixtures.keys()], contamination, final: null };
    return this.current;
  }

  /** Camera mode: the episode ended at its first check_task. */
  get over(): boolean {
    return !!this.current?.final;
  }

  check(world: World, callCount: number) {
    if (!this.current) throw new SimError("no_task", "no task is running; call start_task first (list_tasks shows the options)");
    const cur = this.current;
    if (cur.final) return cur.final as ReturnType<TaskRunner["score"]>;
    const res = this.score(world, callCount);
    if (cur.observe === "camera") cur.final = res;
    return res;
  }

  private score(world: World, callCount: number) {
    const cur = this.current!;
    const def = TASKS.find((t) => t.id === cur.id)!;
    const res = def.check(world, cur.objects);
    const metrics: Record<string, unknown> = {
      sim_time_s: r3(world.data.time - cur.startTime),
      tool_calls: callCount - cur.startCalls,
      collisions: world.metrics.collisions,
      drops: world.metrics.drops,
      observe: cur.observe,
    };
    if (cur.observe === "camera") {
      metrics.contaminated = cur.contamination !== null;
      res.criteria.push({ name: "clean_episode", pass: cur.contamination === null, detail: cur.contamination ?? `first start_task(${cur.id}, seed ${cur.seed}) in this server` });
      if (cur.contamination) {
        res.success = false;
        res.score = 0;
      }
    }
    return { task: cur.id, seed: cur.seed, ...res, metrics };
  }

  clear() {
    this.current = null;
  }
}
