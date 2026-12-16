// The authoritative, headless simulation. Time only advances inside tool calls
// (move, gripper, wait, spawn settling), so a given seed plus a given sequence
// of calls always produces the same world, with or without a viewer attached.
import { getMujoco, OBJ, GEOM, type Mujoco, type MjModel, type MjData } from "./mujoco.ts";
import { IkSolver, type Vec3 } from "./ik.ts";
import { ARM_JOINTS, JAW_JOINT, HOME_QPOS, TCP_TO_TIP, JOINT_ALIASES, loadRobotFiles } from "./robot.ts";
import { BENCH, buildSceneXml, parseColor, type FixtureSpec, type ObjectSpec, type Shape } from "./scene.ts";
import { Rng } from "./rng.ts";

export class SimError extends Error {
  code: string;
  details: Record<string, unknown>;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r4 = (v: number) => Math.round(v * 10000) / 10000;
const r1 = (v: number) => Math.round(v * 10) / 10;

type GeomRole =
  | { kind: "robot"; link: string; jaw: "fixed" | "moving" | null }
  | { kind: "bench" }
  | { kind: "object"; id: string }
  | { kind: "fixture"; id: string; fixture: "zone" | "bin" | "wall" }
  | { kind: "other" };

export interface FrameData {
  version: number;
  time: number;
  xpos: Float32Array;
  xmat: Float32Array;
  tcp: Vec3;
  opening: number;
  held: string | null;
  /** camera positions (3 per camera) and orientations (9 per camera, row-major) */
  campos: Float32Array;
  cammat: Float32Array;
}

export interface WorldEvents {
  frame?: (f: FrameData) => void;
  rebuilt?: () => void;
  /** realtime factor: 0 = as fast as possible, 1 = wall-clock speed */
  pace?: () => number;
}

export interface ContactInfo {
  a: string;
  b: string;
  force: number;
  pos: Vec3;
}

export interface MotionResult {
  tcp: { x: number; y: number; z: number; yaw_deg: number };
  target_error_mm: number;
  duration_s: number;
  path: string;
  holding: string | null;
  warnings: string[];
}

const JAW_MIN = -0.174;
const OPEN_DEFAULT = 0.05;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class World {
  mj!: Mujoco;
  model!: MjModel;
  data!: MjData;
  ik!: IkSolver;
  version = 0;
  seed = 0;
  rng = new Rng(0);
  objects = new Map<string, ObjectSpec>();
  fixtures = new Map<string, FixtureSpec>();
  held: string | null = null;
  lastTarget: { pos: Vec3; yaw: number } | null = null;
  /** cumulative counters since the last reset (used by task scoring) */
  metrics = { collisions: 0, wallTouches: 0, drops: 0 };
  /**
   * "camera": a camera-only task is running, so state() reports objects without
   * poses and collision messages omit the contact point. reset() returns to "state".
   */
  observe: "state" | "camera" = "state";
  workspace = { rmin: 0.1, rmax: 0.27, zmin: TCP_TO_TIP + 0.002, yawRange: 110, samples: [] as { z: number; rmin: number; rmax: number }[] };

  private roles: GeomRole[] = [];
  private armQ: number[] = [];
  private armD: number[] = [];
  private armAct: number[] = [];
  private jawQ = 0;
  private jawAct = 0;
  private tcpSite = 0;
  private padFixed = 0;
  private padMoving = 0;
  private fixedBody = 0;
  private widthTable: { angle: number; width: number }[] = [];
  private forceBuf: any;
  private robotFile = "so_arm100_benchtop.xml";
  private vfs: any;

  events: WorldEvents;
  constructor(events: WorldEvents = {}) {
    this.events = events;
  }

  static async create(events: WorldEvents = {}): Promise<World> {
    const w = new World(events);
    w.mj = await getMujoco();
    const robot = loadRobotFiles();
    w.vfs = new w.mj.MjVFS();
    for (const m of robot.meshes) w.vfs.addBuffer(m.path, m.bytes);
    w.vfs.addBuffer(w.robotFile, new TextEncoder().encode(robot.xml));
    w.forceBuf = new w.mj.DoubleBuffer(6);
    w.compile(true);
    w.ik.table();
    w.computeWorkspace();
    w.reset(0);
    return w;
  }

  // ---------------------------------------------------------------- model --

  private compile(fresh: boolean): void {
    const mj = this.mj;
    const xml = buildSceneXml(this.robotFile, [...this.fixtures.values()], [...this.objects.values()]);
    let model: MjModel;
    try {
      model = mj.MjModel.from_xml_string(xml, this.vfs) as MjModel;
    } catch (e) {
      throw new SimError("model_error", `MuJoCo failed to compile the scene: ${(e as Error).message ?? e}`);
    }
    const data = new mj.MjData(model) as MjData;

    if (!fresh && this.model) {
      // carry the old state across by joint / actuator name
      const old = { m: this.model, d: this.data };
      for (let j = 0; j < model.njnt; j++) {
        const name = mj.mj_id2name(model, OBJ.joint, j);
        const oj = mj.mj_name2id(old.m, OBJ.joint, name);
        if (oj < 0) continue;
        const nq = model.jnt_type[j] === 0 ? 7 : 1;
        const nd = model.jnt_type[j] === 0 ? 6 : 1;
        for (let k = 0; k < nq; k++) data.qpos[model.jnt_qposadr[j] + k] = old.d.qpos[old.m.jnt_qposadr[oj] + k];
        for (let k = 0; k < nd; k++) data.qvel[model.jnt_dofadr[j] + k] = old.d.qvel[old.m.jnt_dofadr[oj] + k];
      }
      for (let a = 0; a < model.nu; a++) {
        const oa = mj.mj_name2id(old.m, OBJ.actuator, mj.mj_id2name(model, OBJ.actuator, a));
        if (oa >= 0) data.ctrl[a] = old.d.ctrl[oa];
      }
      data.time = old.d.time;
    }
    if (this.model) {
      this.ik.dispose();
      this.data.delete();
      this.model.delete();
    }
    this.model = model;
    this.data = data;
    this.index();
    this.ik = new IkSolver(mj, model);
    mj.mj_forward(model, data);
    this.version++;
    this.events.rebuilt?.();
  }

  private index(): void {
    const { mj, model } = this;
    const jid = (n: string) => mj.mj_name2id(model, OBJ.joint, n);
    const aid = (n: string) => mj.mj_name2id(model, OBJ.actuator, n);
    this.armQ = ARM_JOINTS.map((n) => model.jnt_qposadr[jid(n)]);
    this.armD = ARM_JOINTS.map((n) => model.jnt_dofadr[jid(n)]);
    this.armAct = ARM_JOINTS.map((n) => aid(n));
    this.jawQ = model.jnt_qposadr[jid(JAW_JOINT)];
    this.jawAct = aid(JAW_JOINT);
    this.tcpSite = mj.mj_name2id(model, OBJ.site, "tcp");
    this.padFixed = mj.mj_name2id(model, OBJ.geom, "fixed_jaw_pad_2");
    this.padMoving = mj.mj_name2id(model, OBJ.geom, "moving_jaw_pad_2");
    this.fixedBody = mj.mj_name2id(model, OBJ.body, "Fixed_Jaw");
    const base = mj.mj_name2id(model, OBJ.body, "Base");
    const movingBody = mj.mj_name2id(model, OBJ.body, "Moving_Jaw");
    const inRobot = (b: number): boolean => {
      while (b > 0) {
        if (b === base) return true;
        b = model.body_parentid[b];
      }
      return false;
    };
    this.roles = [];
    for (let g = 0; g < model.ngeom; g++) {
      const name = mj.mj_id2name(model, OBJ.geom, g) || "";
      const b = model.geom_bodyid[g];
      if (inRobot(b)) {
        const link = mj.mj_id2name(model, OBJ.body, b);
        this.roles.push({ kind: "robot", link, jaw: b === this.fixedBody ? "fixed" : b === movingBody ? "moving" : null });
      } else if (name === "bench") this.roles.push({ kind: "bench" });
      else if (name.startsWith("obj_")) this.roles.push({ kind: "object", id: name.slice(4) });
      else if (name.startsWith("zone_")) this.roles.push({ kind: "fixture", id: name.slice(5), fixture: "zone" });
      else if (name.startsWith("wall_")) this.roles.push({ kind: "fixture", id: name.slice(5), fixture: "wall" });
      else if (name.startsWith("bin_")) this.roles.push({ kind: "fixture", id: name.slice(4).replace(/_(floor|w\d)$/, ""), fixture: "bin" });
      else this.roles.push({ kind: "other" });
    }
    if (this.widthTable.length === 0) this.buildWidthTable();
  }

  geomRole(g: number): GeomRole {
    return this.roles[g];
  }

  /** Jaw angle <-> opening between the pads, sampled once with forward kinematics. */
  private buildWidthTable(): void {
    const { mj, model } = this;
    const d = new mj.MjData(model) as MjData;
    for (let i = 0; i < 5; i++) d.qpos[this.armQ[i]] = HOME_QPOS[i];
    for (let a = JAW_MIN; a <= 1.75; a += 0.02) {
      d.qpos[this.jawQ] = a;
      mj.mj_kinematics(model, d);
      this.widthTable.push({ angle: a, width: Math.max(0, this.padGap(d)) });
    }
    d.delete();
  }

  /** inner-face gap between the middle jaw pads, measured in the fixed-jaw frame */
  private padGap(d: MjData): number {
    const b = this.fixedBody;
    const R = d.xmat.subarray(9 * b, 9 * b + 9);
    const o = d.xpos.subarray(3 * b, 3 * b + 3);
    const localX = (g: number) => {
      const p = [d.geom_xpos[3 * g] - o[0], d.geom_xpos[3 * g + 1] - o[1], d.geom_xpos[3 * g + 2] - o[2]];
      return R[0] * p[0] + R[3] * p[1] + R[6] * p[2];
    };
    return localX(this.padFixed) - localX(this.padMoving) - 2 * 0.001;
  }

  widthToAngle(width: number): number {
    const t = this.widthTable;
    if (width <= t[0].width) return t[0].angle;
    for (let i = 1; i < t.length; i++) {
      if (t[i].width >= width) {
        const a = t[i - 1], b = t[i];
        return a.angle + ((width - a.width) / (b.width - a.width)) * (b.angle - a.angle);
      }
    }
    return t[t.length - 1].angle;
  }

  maxOpening(): number {
    return Math.max(...this.widthTable.map((e) => e.width));
  }

  /** Reach envelope for top-down grasps (rotationally symmetric about the base axis). */
  private computeWorkspace(): void {
    const samples = this.ik.workspace().map((e) => ({ z: e.z, rmin: r3(e.rmin), rmax: r3(e.rmax) }));
    const low = samples.find((e) => e.z >= TCP_TO_TIP) ?? samples[0];
    this.workspace = {
      rmin: low.rmin,
      rmax: low.rmax,
      zmin: r3(TCP_TO_TIP + 0.002),
      yawRange: r1(this.ik.hi[0] * DEG),
      samples,
    };
  }

  // ---------------------------------------------------------------- scene --

  reset(seed: number): void {
    this.seed = seed;
    this.rng = new Rng(seed);
    this.objects.clear();
    this.fixtures.clear();
    this.held = null;
    this.lastTarget = null;
    this.metrics = { collisions: 0, wallTouches: 0, drops: 0 };
    this.observe = "state";
    this.compile(true);
    const d = this.data;
    for (let i = 0; i < 5; i++) {
      d.qpos[this.armQ[i]] = HOME_QPOS[i];
      d.ctrl[this.armAct[i]] = HOME_QPOS[i];
    }
    d.qpos[this.jawQ] = HOME_QPOS[5];
    d.ctrl[this.jawAct] = HOME_QPOS[5];
    d.time = 0;
    this.mj.mj_forward(this.model, d);
    this.emitFrame();
  }

  addFixture(fx: Omit<FixtureSpec, "rgba" | "color"> & { color: string }): FixtureSpec {
    if (this.fixtures.has(fx.id) || this.objects.has(fx.id)) throw new SimError("duplicate_id", `id "${fx.id}" is already used`);
    const c = parseColor(fx.color);
    const spec: FixtureSpec = { ...fx, color: c.name, rgba: c.rgba };
    this.fixtures.set(fx.id, spec);
    this.compile(false);
    this.emitFrame();
    return spec;
  }

  /** Free bench spot inside the reachable annulus, chosen with the scene RNG. */
  randomFreeSpot(footprint: number, clearance = 0.03, rRange: [number, number] = [0.14, 0.235], angRange = 55): [number, number] {
    for (let tries = 0; tries < 400; tries++) {
      const r = this.rng.range(rRange[0], rRange[1]);
      const a = this.rng.range(-angRange, angRange) * RAD;
      const p: [number, number] = [r * Math.cos(a), r * Math.sin(a)];
      if (!this.footprintBlocked(p, footprint / 2 + clearance)) return [r4(p[0]), r4(p[1])];
    }
    throw new SimError("no_space", "could not find a free spot on the bench; remove some objects first");
  }

  private footprintBlocked(p: [number, number], radius: number, ignore?: string): string | null {
    for (const o of this.objects.values()) {
      if (o.id === ignore) continue;
      const q = this.objectPose(o.id).pos;
      const ro = Math.hypot(o.size[0], o.size[1]) / 2;
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) < radius + ro * 0.8) return o.id;
    }
    for (const fx of this.fixtures.values()) {
      if (fx.kind === "zone") continue;
      const rf = Math.hypot(fx.size[0], fx.size[1]) / 2;
      if (Math.hypot(p[0] - fx.pos[0], p[1] - fx.pos[1]) < radius + rf * 0.85) return fx.id;
    }
    return null;
  }

  spawnObject(args: {
    shape: Shape;
    size?: number[];
    color: string;
    x?: number;
    y?: number;
    z?: number;
    yaw_deg?: number;
    id?: string;
  }): ObjectSpec {
    const c = parseColor(args.color);
    const shape = args.shape;
    let size: [number, number, number];
    const s = args.size ?? [];
    if (shape === "box") size = [s[0] ?? 0.03, s[1] ?? s[0] ?? 0.03, s[2] ?? s[0] ?? 0.03];
    else if (shape === "cylinder") size = [s[0] ?? 0.03, s[0] ?? 0.03, s[1] ?? s[2] ?? 0.04];
    else size = [s[0] ?? 0.035, s[0] ?? 0.035, s[0] ?? 0.035];
    for (const v of size) {
      if (!(v >= 0.01 && v <= 0.08)) throw new SimError("bad_size", `object dimensions must be between 0.01 and 0.08 m (got ${size.join(", ")})`);
    }
    let id = args.id?.trim();
    if (id) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(id)) throw new SimError("bad_id", `id "${id}" must start with a letter and use only letters, digits and _`);
      if (this.objects.has(id) || this.fixtures.has(id)) throw new SimError("duplicate_id", `id "${id}" is already used`);
    } else {
      const stem = c.name.startsWith("#") ? shape : c.name;
      let n = 1;
      while (this.objects.has(`${stem}_${n}`)) n++;
      id = `${stem}_${n}`;
    }
    let x = args.x, y = args.y;
    const footprint = Math.max(size[0], size[1]);
    if (x === undefined || y === undefined) {
      if ((x === undefined) !== (y === undefined)) throw new SimError("bad_pose", "give both x and y, or neither (then a free spot is picked)");
      [x, y] = this.randomFreeSpot(footprint);
    }
    const bx = [BENCH.center[0] - BENCH.half[0], BENCH.center[0] + BENCH.half[0]];
    const by = [BENCH.center[1] - BENCH.half[1], BENCH.center[1] + BENCH.half[1]];
    if (x < bx[0] + footprint / 2 || x > bx[1] - footprint / 2 || y < by[0] + footprint / 2 || y > by[1] - footprint / 2) {
      throw new SimError("off_bench", `(${x}, ${y}) is off the bench; x must be in [${r3(bx[0])}, ${r3(bx[1])}] and y in [${r3(by[0])}, ${r3(by[1])}]`);
    }
    if (Math.hypot(x, y) < 0.07 + footprint / 2) throw new SimError("collision", `(${x}, ${y}) is inside the robot's base; keep objects at least ${r3(0.07 + footprint / 2)} m from the origin`);
    const restZ = size[2] / 2 + 0.0005;
    const z = args.z ?? restZ;
    if (z < restZ - 1e-6) throw new SimError("bad_pose", `z=${z} would sink the object into the bench; its centre must be at least ${r4(restZ)} m`);
    if (z < restZ + 0.01) {
      const hit = this.footprintBlocked([x, y], footprint / 2);
      if (hit) throw new SimError("collision", `that spot overlaps "${hit}"; pick another x/y, or give a higher z to drop it on top`);
    }
    const spec: ObjectSpec = {
      id,
      shape,
      size,
      color: c.name,
      rgba: c.rgba,
      pos: [r4(x), r4(y), r4(z)],
      yaw: (args.yaw_deg ?? 0) * RAD,
      density: 500,
    };
    this.objects.set(id, spec);
    this.compile(false);
    this.emitFrame();
    return spec;
  }

  removeObject(id: string): void {
    if (!this.objects.has(id)) throw new SimError("unknown_object", `no object "${id}"; existing: ${[...this.objects.keys()].join(", ") || "none"}`);
    this.objects.delete(id);
    if (this.held === id) this.held = null;
    this.compile(false);
    this.emitFrame();
  }

  // ---------------------------------------------------------------- state --

  armAngles(): number[] {
    return this.armQ.map((a) => this.data.qpos[a]);
  }

  /** Centre of the jaw opening relative to the tcp site, along the site x axis. */
  graspOffset(): number {
    const d = this.data;
    const b = this.fixedBody;
    const R = d.xmat.subarray(9 * b, 9 * b + 9);
    const o = d.xpos.subarray(3 * b, 3 * b + 3);
    const localX = (g: number) => {
      const p = [d.geom_xpos[3 * g] - o[0], d.geom_xpos[3 * g + 1] - o[1], d.geom_xpos[3 * g + 2] - o[2]];
      return R[0] * p[0] + R[3] * p[1] + R[6] * p[2];
    };
    return (localX(this.padFixed) + localX(this.padMoving)) / 2;
  }

  /** Grasp point: centre of the current jaw opening, 12 mm above the fingertips. */
  tcpPose(): { pos: Vec3; yaw: number; tilt: number } {
    const d = this.data, s = this.tcpSite;
    const m = d.site_xmat.subarray(9 * s, 9 * s + 9);
    const off = this.graspOffset();
    // jaw-closing axis = site x; yaw 0 means it lies along world +Y
    let yaw = Math.atan2(m[3], m[0]) - Math.PI / 2;
    while (yaw <= -Math.PI / 2) yaw += Math.PI;
    while (yaw > Math.PI / 2) yaw -= Math.PI;
    const tilt = Math.acos(Math.max(-1, Math.min(1, m[7]))); // angle between site +y and world +z
    return { pos: [d.site_xpos[3 * s] + off * m[0], d.site_xpos[3 * s + 1] + off * m[3], d.site_xpos[3 * s + 2] + off * m[6]], yaw, tilt };
  }

  opening(): number {
    return Math.max(0, this.padGap(this.data));
  }

  objectPose(id: string): { pos: Vec3; quat: [number, number, number, number]; yaw: number; tilt: number } {
    const b = this.mj.mj_name2id(this.model, OBJ.body, `obj_${id}`);
    const d = this.data;
    const p = d.xpos.subarray(3 * b, 3 * b + 3);
    const q = d.xquat.subarray(4 * b, 4 * b + 4);
    const [w, x, y, z] = q;
    const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
    const zz = 1 - 2 * (x * x + y * y); // world-z component of body z
    return { pos: [p[0], p[1], p[2]], quat: [w, x, y, z], yaw, tilt: Math.acos(Math.max(-1, Math.min(1, zz))) };
  }

  roleName(g: number): string {
    const r = this.roles[g];
    if (r.kind === "robot") return r.jaw ? `gripper.${r.jaw}_jaw` : `arm.${r.link}`;
    if (r.kind === "object") return r.id;
    if (r.kind === "fixture") return r.id;
    if (r.kind === "bench") return "bench";
    return `geom${g}`;
  }

  contacts(minForce = 0.01): ContactInfo[] {
    const { mj, model, data } = this;
    const out: ContactInfo[] = [];
    const n = data.ncon;
    if (n === 0) return out;
    const vec = data.contact;
    try {
      for (let i = 0; i < n; i++) {
        const c = vec.get(i);
        if (!c) continue;
        const g1 = c.geom1, g2 = c.geom2;
        const pos = c.pos;
        const p: Vec3 = [pos[0], pos[1], pos[2]];
        c.delete();
        mj.mj_contactForce(model, data, i, this.forceBuf);
        const fn = Math.abs(this.forceBuf.GetView()[0]);
        if (fn < minForce) continue;
        out.push({ a: this.roleName(g1), b: this.roleName(g2), force: fn, pos: p, ...{ g1, g2 } } as ContactInfo & { g1: number; g2: number });
      }
    } finally {
      vec.delete();
    }
    return out;
  }

  /** Object gripped between both jaws, if any. */
  detectGrasp(): string | null {
    const touchFixed = new Set<string>();
    const touchMoving = new Set<string>();
    for (const c of this.contacts(0.2) as (ContactInfo & { g1: number; g2: number })[]) {
      for (const [ga, gb] of [[c.g1, c.g2], [c.g2, c.g1]]) {
        const ra = this.roles[ga], rb = this.roles[gb];
        if (ra.kind === "robot" && ra.jaw && rb.kind === "object") (ra.jaw === "fixed" ? touchFixed : touchMoving).add(rb.id);
      }
    }
    for (const id of touchFixed) if (touchMoving.has(id)) return id;
    return null;
  }

  /** What each object rests on, and which fixture footprint contains it. */
  objectReport(): Record<string, unknown>[] {
    const cons = this.contacts(0.02) as (ContactInfo & { g1: number; g2: number })[];
    return [...this.objects.values()].map((o) => {
      const pose = this.objectPose(o.id);
      const below = new Set<string>();
      for (const c of cons) {
        let other: number | null = null;
        if (this.roles[c.g1].kind === "object" && (this.roles[c.g1] as any).id === o.id) other = c.g2;
        else if (this.roles[c.g2].kind === "object" && (this.roles[c.g2] as any).id === o.id) other = c.g1;
        if (other === null) continue;
        if (c.pos[2] < pose.pos[2] - 0.003) below.add(this.roleName(other));
      }
      const inside = [...this.fixtures.values()].filter((fx) => fx.kind !== "wall" && this.insideFixture(pose.pos, fx)).map((fx) => fx.id);
      return {
        id: o.id,
        shape: o.shape,
        color: o.color,
        size_m: o.size.map(r4),
        pos: pose.pos.map(r4),
        yaw_deg: r1(pose.yaw * DEG),
        upright: pose.tilt < 10 * RAD,
        resting_on: [...below],
        inside: inside,
        held: this.held === o.id,
      };
    });
  }

  insideFixture(p: Vec3 | number[], fx: FixtureSpec, margin = 0): boolean {
    const dx = p[0] - fx.pos[0], dy = p[1] - fx.pos[1];
    const c = Math.cos(-fx.yaw), s = Math.sin(-fx.yaw);
    const lx = c * dx - s * dy, ly = s * dx + c * dy;
    return Math.abs(lx) <= fx.size[0] / 2 - margin && Math.abs(ly) <= fx.size[1] / 2 - margin;
  }

  state(): Record<string, unknown> {
    const q = this.armAngles();
    const tcp = this.tcpPose();
    const limits = ARM_JOINTS.map((_, i) => [r1(this.ik.lo[i] * DEG), r1(this.ik.hi[i] * DEG)]);
    const pairs = new Map<string, number>();
    for (const c of this.contacts(0.05)) {
      if (c.a.startsWith("arm.") && c.b.startsWith("arm.")) continue;
      if (c.a.startsWith("gripper.") && c.b.startsWith("gripper.")) continue;
      const key = [c.a, c.b].sort().join(" <-> ");
      pairs.set(key, (pairs.get(key) ?? 0) + c.force);
    }
    return {
      time_s: r3(this.data.time),
      seed: this.seed,
      arm: {
        joints_deg: Object.fromEntries(ARM_JOINTS.map((n, i) => [n, r1(q[i] * DEG)])),
        joint_limits_deg: Object.fromEntries(ARM_JOINTS.map((n, i) => [n, limits[i]])),
        tcp: { x: r4(tcp.pos[0]), y: r4(tcp.pos[1]), z: r4(tcp.pos[2]), yaw_deg: r1(tcp.yaw * DEG), pointing_down: tcp.tilt < 5 * RAD },
        gripper: { opening_m: r4(this.opening()), holding: this.held },
      },
      objects: this.observe === "camera" ? [...this.objects.values()].map((o) => ({ id: o.id, shape: o.shape, color: o.color, size_m: o.size.map(r4), held: this.held === o.id })) : this.objectReport(),
      fixtures: [...this.fixtures.values()].map((fx) => ({ id: fx.id, kind: fx.kind, label: fx.label, color: fx.color, pos: fx.pos.map(r4), size_m: fx.size.map(r4), yaw_deg: r1(fx.yaw * DEG) })),
      contacts: [...pairs.entries()].map(([k, f]) => ({ pair: k, force_n: r1(f) })),
    };
  }

  // -------------------------------------------------------------- physics --

  emitFrame(): void {
    if (!this.events.frame) return;
    const d = this.data;
    const tcp = this.tcpPose().pos;
    this.events.frame({
      version: this.version,
      time: d.time,
      xpos: new Float32Array(d.geom_xpos),
      xmat: new Float32Array(d.geom_xmat),
      tcp,
      opening: this.opening(),
      held: this.held,
      campos: new Float32Array(d.cam_xpos),
      cammat: new Float32Array(d.cam_xmat),
    });
  }

  /**
   * Step physics for `seconds`. `perStep` runs before every step (set ctrl);
   * `check` runs every 5 steps and may return a reason to stop early.
   */
  private async run(seconds: number, perStep?: (k: number) => void, check?: () => string | null): Promise<string | null> {
    const { mj, model, data } = this;
    const dt = model.opt.timestep;
    const n = Math.max(1, Math.round(seconds / dt));
    const frameEvery = Math.max(1, Math.round(1 / 30 / dt));
    const wall0 = performance.now();
    const sim0 = data.time;
    for (let k = 0; k < n; k++) {
      perStep?.(k);
      mj.mj_step(model, data);
      if (check && k % 5 === 4) {
        const why = check();
        if (why) {
          this.emitFrame();
          return why;
        }
      }
      if (k % frameEvery === frameEvery - 1) {
        this.emitFrame();
        const pace = this.events.pace?.() ?? 0;
        if (pace > 0) {
          const ahead = (data.time - sim0) * 1000 / pace - (performance.now() - wall0);
          if (ahead > 1) await sleep(ahead);
        }
      }
    }
    this.emitFrame();
    return null;
  }

  async wait(seconds: number): Promise<void> {
    if (!(seconds > 0 && seconds <= 10)) throw new SimError("bad_duration", "seconds must be in (0, 10]");
    await this.run(seconds);
    this.updateHeld();
  }

  /** Let a freshly spawned object settle (counts as sim time). */
  async settle(seconds = 0.3): Promise<void> {
    await this.run(seconds);
  }

  private collisionCheck(): string | null {
    for (const c of this.contacts(0.6) as (ContactInfo & { g1: number; g2: number })[]) {
      for (const [ga, gb] of [[c.g1, c.g2], [c.g2, c.g1]]) {
        const ra = this.roles[ga], rb = this.roles[gb];
        // the contact point would locate the object, so camera mode leaves it out
        const at = this.observe === "camera" ? "" : ` at (${r3(c.pos[0])}, ${r3(c.pos[1])}, ${r3(c.pos[2])})`;
        if (ra.kind === "robot") {
          if (rb.kind === "bench") return `${this.roleName(ga)} hit the bench${at}`;
          if (rb.kind === "fixture") return `${this.roleName(ga)} hit ${rb.fixture} "${rb.id}"${at}`;
          if (rb.kind === "object" && rb.id !== this.held && c.force > 1.5) return `${this.roleName(ga)} hit object "${rb.id}"${at}`;
        }
        if (ra.kind === "object" && ra.id === this.held && rb.kind === "fixture" && rb.fixture === "wall") {
          this.metrics.wallTouches++;
          return `held object "${ra.id}" hit wall "${rb.id}"${at}`;
        }
      }
    }
    return null;
  }

  private updateHeld(): string[] {
    const notes: string[] = [];
    if (this.held) {
      const g = this.detectGrasp();
      if (g !== this.held) {
        notes.push(`"${this.held}" is no longer between the jaws (dropped or slipped)`);
        this.metrics.drops++;
        this.held = g;
      }
    }
    return notes;
  }

  /** Track arm ctrl along a joint-space path (list of 5-vectors) with min-jerk timing. */
  private async followPath(path: number[][], duration: number): Promise<string | null> {
    const d = this.data;
    const seg: number[] = [0];
    for (let i = 1; i < path.length; i++) seg.push(seg[i - 1] + Math.max(1e-9, Math.max(...path[i].map((v, j) => Math.abs(v - path[i - 1][j])))));
    const total = seg[seg.length - 1];
    const dt = this.model.opt.timestep;
    const steps = Math.max(1, Math.round(duration / dt));
    const ctrlAt = (k: number) => {
      const t = Math.min(1, (k + 1) / steps);
      const s = (10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5) * total;
      let i = 1;
      while (i < seg.length - 1 && seg[i] < s) i++;
      const a = seg[i - 1], b = seg[i];
      const u = b > a ? Math.min(1, Math.max(0, (s - a) / (b - a))) : 1;
      for (let j = 0; j < 5; j++) d.ctrl[this.armAct[j]] = path[i - 1][j] + u * (path[i][j] - path[i - 1][j]);
    };
    const why = await this.run(duration, ctrlAt, () => this.collisionCheck());
    if (why) {
      // freeze where we are and let the contact relax
      this.metrics.collisions++;
      for (let j = 0; j < 5; j++) d.ctrl[this.armAct[j]] = d.qpos[this.armQ[j]];
      await this.run(0.25);
      return why;
    }
    // settle on the final waypoint
    await this.run(0.12);
    for (let i = 0; i < 25; i++) {
      const err = Math.max(...this.armQ.map((a, j) => Math.abs(d.qpos[a] - path[path.length - 1][j])));
      const vel = Math.max(...this.armD.map((a) => Math.abs(d.qvel[a])));
      if (err < 0.004 && vel < 0.02) break;
      await this.run(0.04);
    }
    return null;
  }

  private motionResult(path: string, target: Vec3 | null, t0: number, warnings: string[]): MotionResult {
    const tcp = this.tcpPose();
    warnings.push(...this.updateHeld());
    const err = target ? Math.hypot(tcp.pos[0] - target[0], tcp.pos[1] - target[1], tcp.pos[2] - target[2]) : 0;
    if (target && err > 0.004) warnings.push(`tcp stopped ${r1(err * 1000)} mm from the target (blocked or overloaded)`);
    return {
      tcp: { x: r4(tcp.pos[0]), y: r4(tcp.pos[1]), z: r4(tcp.pos[2]), yaw_deg: r1(tcp.yaw * DEG) },
      target_error_mm: r1(err * 1000),
      duration_s: r3(this.data.time - t0),
      path,
      holding: this.held,
      warnings,
    };
  }

  /**
   * A nearby point the arm can reach with the gripper pointing down: the target
   * clamped into the reach table (height, radius, base rotation), confirmed by
   * IK, stepping toward the middle of the reach band if the edge fails.
   */
  private closestReachable(target: Vec3, yaw: number, q0: number[]): Vec3 | null {
    const ws = this.workspace;
    const s = ws.samples;
    if (!s.length) return null;
    const z = Math.min(s[s.length - 1].z, Math.max(ws.zmin, s[0].z, target[2]));
    // conservative radial band at z: intersect the table rows just below and above it
    const below = [...s].reverse().find((e) => e.z <= z + 1e-9) ?? s[0];
    const above = s.find((e) => e.z >= z - 1e-9) ?? s[s.length - 1];
    const rmin = Math.max(below.rmin, above.rmin) + 0.003;
    const rmax = Math.min(below.rmax, above.rmax) - 0.003;
    const raw = Math.atan2(target[1], target[0]);
    const mid = (rmin + rmax) / 2;
    // near the base-rotation limit the jaw offset can need a few more degrees, so step inward
    for (const margin of [1, 6, 15]) {
      const lim = (ws.yawRange - margin) * RAD;
      if (margin > 1 && Math.abs(raw) <= lim) break;
      const ang = Math.min(lim, Math.max(-lim, raw));
      // radial position of the target projected onto the clamped direction
      const r0 = Math.min(rmax, Math.max(rmin, Math.hypot(target[0], target[1]) * Math.max(0, Math.cos(raw - ang))));
      for (const f of [0, 0.5, 1]) {
        const rc = r0 + f * (mid - r0);
        const p: Vec3 = [r3(rc * Math.cos(ang)), r3(rc * Math.sin(ang)), r3(z)];
        if (this.ik.solveBest(p, yaw, q0).ok) return p;
      }
    }
    return null;
  }

  private diagnoseUnreachable(target: Vec3, yaw: number, q0: number[]): SimError {
    const r = Math.hypot(target[0], target[1]);
    const ang = Math.atan2(target[1], target[0]) * DEG;
    const ws = this.workspace;
    const top = ws.samples[ws.samples.length - 1];
    const near = ws.samples.reduce((a, b) => (Math.abs(b.z - target[2]) < Math.abs(a.z - target[2]) ? b : a));
    let reason = "outside the arm's top-down workspace (wrist pitch limit)";
    if (Math.abs(ang) > ws.yawRange) reason = `direction ${r1(ang)} deg is outside the base rotation range (+/-${ws.yawRange} deg)`;
    else if (target[2] > top.z + 0.005) reason = `too high: the gripper can point straight down only up to z~${top.z} m (at r ${top.rmin}-${top.rmax} m)`;
    else if (r > near.rmax) reason = `too far: ${r3(r)} m from the base axis; top-down reach at z~${near.z} is ${near.rmin}-${near.rmax} m`;
    else if (r < near.rmin) reason = `too close: ${r3(r)} m from the base axis; top-down reach at z~${near.z} is ${near.rmin}-${near.rmax} m`;
    return new SimError("unreachable", `target (${r3(target[0])}, ${r3(target[1])}, ${r3(target[2])}) is unreachable with the gripper pointing down: ${reason}`, {
      closest_reachable: this.closestReachable(target, yaw, q0),
      reach_by_height: ws.samples.filter((_, i) => i % 2 === 0).map((e) => ({ z: e.z, r_min: e.rmin, r_max: e.rmax })),
      base_yaw_range_deg: ws.yawRange,
    });
  }

  async moveArmTo(x: number, y: number, z: number, yawDeg = 0, opts: { speed?: number; path?: "auto" | "linear" | "joint" } = {}): Promise<MotionResult> {
    const target: Vec3 = [x, y, z];
    const yaw = yawDeg * RAD;
    if (z - TCP_TO_TIP < 0.002) {
      throw new SimError("below_bench", `z=${z} puts the fingertips into the bench; the grasp point sits ${TCP_TO_TIP * 1000} mm above the tips, so z must be >= ${r3(TCP_TO_TIP + 0.002)}`);
    }
    const speed = Math.min(0.4, Math.max(0.02, opts.speed ?? 0.12));
    const q0 = this.armAngles();
    this.ik.offset = this.graspOffset();
    const best = this.ik.solveBest(target, yaw, q0);
    if (!best.ok) throw this.diagnoseUnreachable(target, yaw, q0);
    this.lastTarget = { pos: target, yaw };

    const cur = this.tcpPose();
    const dist = Math.hypot(target[0] - cur.pos[0], target[1] - cur.pos[1], target[2] - cur.pos[2]);
    const mode = opts.path ?? "auto";
    let path: number[][] | null = null;
    let used = "joint";
    if (mode !== "joint" && cur.tilt < 8 * RAD) {
      // straight line for the tcp, IK at ~8 mm spacing, seeded continuously
      let yawEnd = yaw;
      const finalYaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      // choose the equivalent end yaw (mod 180) closest to the current one
      for (const cand of [finalYaw, finalYaw + Math.PI, finalYaw - Math.PI]) if (Math.abs(cand - cur.yaw) < Math.abs(yawEnd - cur.yaw)) yawEnd = cand;
      const n = Math.max(1, Math.ceil(Math.max(dist / 0.008, Math.abs(yawEnd - cur.yaw) / (10 * RAD))));
      const pts: number[][] = [q0];
      let q = q0;
      let okLine = true;
      for (let i = 1; i <= n; i++) {
        const u = i / n;
        const p: Vec3 = [cur.pos[0] + u * (target[0] - cur.pos[0]), cur.pos[1] + u * (target[1] - cur.pos[1]), cur.pos[2] + u * (target[2] - cur.pos[2])];
        const yy = cur.yaw + u * (yawEnd - cur.yaw);
        const r = this.ik.solve(p, yy, q, 80);
        const jump = Math.max(...r.q.map((v, j) => Math.abs(v - q[j])));
        if (!r.ok || jump > 0.35) {
          okLine = false;
          break;
        }
        pts.push(r.q);
        q = r.q;
      }
      if (okLine) {
        path = pts;
        used = "linear";
      } else if (mode === "linear") {
        throw new SimError("no_straight_path", "a straight-line tcp path to the target leaves the workspace or flips the wrist; retry with path='joint' or add an intermediate waypoint");
      }
    }
    if (!path) path = [q0, best.q];
    const travel = Math.max(...path[path.length - 1].map((v, j) => Math.abs(v - q0[j])));
    const duration = Math.max(0.3, dist / speed, travel / 1.6);
    const t0 = this.data.time;
    const why = await this.followPath(path, duration);
    if (why) {
      const tcp = this.tcpPose();
      throw new SimError("collision", `motion stopped: ${why}. The arm is holding its current pose.`, {
        tcp: { x: r4(tcp.pos[0]), y: r4(tcp.pos[1]), z: r4(tcp.pos[2]) },
        holding: this.held,
      });
    }
    return this.motionResult(used, target, t0, []);
  }

  resolveJoint(name: string): string {
    const k = JOINT_ALIASES[name.toLowerCase()] ?? name;
    if (![...ARM_JOINTS, JAW_JOINT].includes(k as any)) {
      throw new SimError("unknown_joint", `unknown joint "${name}"; use ${ARM_JOINTS.join(", ")} (aliases: base, shoulder, elbow, wrist_pitch, wrist_roll)`);
    }
    return k;
  }

  async setJoints(jointsDeg: Record<string, number>, speedDegS = 90): Promise<MotionResult> {
    const q0 = this.armAngles();
    const q1 = q0.slice();
    for (const [name, deg] of Object.entries(jointsDeg)) {
      const k = this.resolveJoint(name);
      if (k === JAW_JOINT) throw new SimError("use_gripper", "the jaw is driven with the gripper tool, not set_joints");
      const i = ARM_JOINTS.indexOf(k as any);
      const v = deg * RAD;
      if (v < this.ik.lo[i] - 1e-6 || v > this.ik.hi[i] + 1e-6) {
        throw new SimError("joint_limit", `${k}=${deg} deg is outside its range [${r1(this.ik.lo[i] * DEG)}, ${r1(this.ik.hi[i] * DEG)}] deg`);
      }
      q1[i] = v;
    }
    const travel = Math.max(...q1.map((v, j) => Math.abs(v - q0[j])));
    const duration = Math.max(0.3, travel / (Math.min(180, Math.max(10, speedDegS)) * RAD));
    const t0 = this.data.time;
    this.lastTarget = null;
    const why = await this.followPath([q0, q1], duration);
    if (why) throw new SimError("collision", `motion stopped: ${why}. The arm is holding its current pose.`, { holding: this.held });
    return this.motionResult("joint", null, t0, []);
  }

  async gripper(action: "open" | "close" | "width", width?: number): Promise<Record<string, unknown>> {
    const d = this.data;
    const before = this.held;
    let targetAngle: number;
    if (action === "close") targetAngle = JAW_MIN;
    else {
      const w = width ?? OPEN_DEFAULT;
      const maxW = this.maxOpening();
      if (!(w >= 0 && w <= maxW)) throw new SimError("bad_width", `width must be between 0 and ${r3(maxW)} m`);
      targetAngle = this.widthToAngle(w);
    }
    const a0 = d.ctrl[this.jawAct];
    const travel = Math.abs(targetAngle - d.qpos[this.jawQ]);
    const duration = Math.max(0.25, travel / 2.5);
    const t0 = d.time;
    await this.run(duration, (k) => {
      const u = Math.min(1, (k + 1) / Math.round(duration / this.model.opt.timestep));
      d.ctrl[this.jawAct] = a0 + u * (targetAngle - a0);
    });
    await this.run(0.25);
    const now = this.detectGrasp();
    const notes: string[] = [];
    if (action === "close") {
      this.held = now;
      if (now) notes.push(`holding "${now}"`);
      else notes.push("closed on nothing");
    } else {
      this.held = now;
      if (before && !now) notes.push(`released "${before}"`);
      if (now) notes.push(`still gripping "${now}" (opening too small to release it)`);
    }
    return {
      action,
      opening_m: r4(this.opening()),
      holding: this.held,
      duration_s: r3(d.time - t0),
      note: notes.join("; "),
    };
  }

  cameraPose(name: string): { pos: number[]; mat: number[]; fovy: number } {
    const id = this.mj.mj_name2id(this.model, OBJ.camera, name);
    if (id < 0) throw new SimError("unknown_camera", `unknown camera "${name}"; use overhead, front or wrist`);
    const d = this.data;
    return {
      pos: Array.from(d.cam_xpos.subarray(3 * id, 3 * id + 3)),
      mat: Array.from(d.cam_xmat.subarray(9 * id, 9 * id + 9)),
      fovy: this.model.cam_fovy[id],
    };
  }

  // ------------------------------------------------------- viewer support --

  /** Static description of every visible geom plus mesh index, for the viewer. */
  describeScene(): Record<string, unknown> {
    const { mj, model } = this;
    const geoms = [];
    for (let g = 0; g < model.ngeom; g++) {
      const group = model.geom_group[g];
      if (group > 2) continue; // collision-only (3) and helper geoms
      const type = model.geom_type[g];
      const matid = model.geom_matid[g];
      const rgba = matid >= 0 ? Array.from(model.mat_rgba.subarray(4 * matid, 4 * matid + 4)) : Array.from(model.geom_rgba.subarray(4 * g, 4 * g + 4));
      const role = this.roles[g];
      geoms.push({
        index: g,
        name: mj.mj_id2name(model, OBJ.geom, g) || "",
        type: Object.keys(GEOM).find((k) => (GEOM as any)[k] === type),
        size: Array.from(model.geom_size.subarray(3 * g, 3 * g + 3)),
        rgba: (rgba as number[]).map((v) => Math.round(v * 1000) / 1000),
        mesh: type === GEOM.mesh ? model.geom_dataid[g] : -1,
        role: role.kind,
        ref: role.kind === "object" || role.kind === "fixture" ? (role as any).id : role.kind === "robot" ? (role as any).link : null,
      });
    }
    return {
      version: this.version,
      ngeom: model.ngeom,
      geoms,
      objects: [...this.objects.values()].map((o) => ({ id: o.id, shape: o.shape, size: o.size, color: o.color })),
      fixtures: [...this.fixtures.values()].map((f) => ({ id: f.id, kind: f.kind, pos: f.pos, size: f.size, yaw: f.yaw, label: f.label, color: f.color })),
      bench: { center: BENCH.center, half: BENCH.half },
      workspace: this.workspace,
      cameras: ["overhead", "front", "wrist"].map((n) => ({ name: n, index: mj.mj_name2id(model, OBJ.camera, n), ...this.cameraPose(n) })),
      seed: this.seed,
    };
  }

  /** Robot meshes packed as [nmesh, (nvert, nface)*, verts f32..., faces u32...] little-endian. */
  meshBlob(): Buffer {
    const m = this.model;
    const n = m.nmesh;
    const header = new Uint32Array(1 + 2 * n);
    header[0] = n;
    const parts: Buffer[] = [];
    for (let i = 0; i < n; i++) {
      const va = m.mesh_vertadr[i], vn = m.mesh_vertnum[i];
      const fa = m.mesh_faceadr[i], fn = m.mesh_facenum[i];
      header[1 + 2 * i] = vn;
      header[2 + 2 * i] = fn;
      parts.push(Buffer.from(new Float32Array(m.mesh_vert.subarray(3 * va, 3 * (va + vn))).buffer));
      parts.push(Buffer.from(new Uint32Array(m.mesh_face.subarray(3 * fa, 3 * (fa + fn))).buffer));
    }
    return Buffer.concat([Buffer.from(header.buffer), ...parts]);
  }
}
