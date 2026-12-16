// Damped-least-squares inverse kinematics for a top-down grasp pose using
// MuJoCo's own kinematics and site Jacobian, so it always matches the model.
//
// Target: tcp position (x, y, z) with the gripper pointing straight down and
// the jaws closing along the horizontal direction given by yaw. The SO-ARM100
// is a 5-DoF arm whose pitch joints share one axis, so this 6-D pose is
// exactly reachable (the "axis vertical" constraint costs one DoF, not two).
import type { Mujoco, MjModel, MjData } from "./mujoco.ts";
import { OBJ } from "./mujoco.ts";
import { ARM_JOINTS, loadIkSeeds, loadRobotFiles } from "./robot.ts";

export type Vec3 = [number, number, number];

export interface IkResult {
  q: number[];
  posErr: number;
  rotErr: number;
  ok: boolean;
  /** tcp position the solution actually reaches */
  reached: Vec3;
}

const ROT_WEIGHT = 0.1; // 1 rad of orientation error ~ 10 cm of position error
const POS_TOL = 0.0006;
const ROT_TOL = 0.012;
const UP_MIN = Math.cos(0.035); // gripper axis within 2 deg of vertical

export class IkSolver {
  private data: MjData;
  private jacp: any;
  private jacr: any;
  private qadr: number[];
  private dadr: number[];
  readonly lo: number[];
  readonly hi: number[];
  private site: number;
  private nv: number;
  /**
   * Offset (m) of the grasp point from the tcp site along the jaw-closing axis
   * (site x). With one fixed and one swinging jaw, the centre of the opening
   * moves as the gripper opens, so the world sets this before each solve.
   */
  offset = 0;

  private mj: Mujoco;
  private model: MjModel;

  constructor(mj: Mujoco, model: MjModel) {
    this.mj = mj;
    this.model = model;
    this.data = new mj.MjData(model);
    this.nv = model.nv;
    this.jacp = new mj.DoubleBuffer(3 * this.nv);
    this.jacr = new mj.DoubleBuffer(3 * this.nv);
    const ids = ARM_JOINTS.map((n) => mj.mj_name2id(model, OBJ.joint, n));
    this.qadr = ids.map((j) => model.jnt_qposadr[j]);
    this.dadr = ids.map((j) => model.jnt_dofadr[j]);
    this.lo = ids.map((j) => model.jnt_range[2 * j]);
    this.hi = ids.map((j) => model.jnt_range[2 * j + 1]);
    this.site = mj.mj_name2id(model, OBJ.site, "tcp");
  }

  dispose(): void {
    this.data.delete();
    this.jacp.delete();
    this.jacr.delete();
  }

  /** Forward kinematics of the grasp point for arm angles q. */
  fk(q: number[]): { pos: Vec3; mat: number[] } {
    const d = this.data;
    for (let i = 0; i < 5; i++) d.qpos[this.qadr[i]] = q[i];
    this.mj.mj_kinematics(this.model, d);
    const s = this.site;
    const p = d.site_xpos;
    const m = Array.from(d.site_xmat.subarray(9 * s, 9 * s + 9)) as number[];
    const o = this.offset;
    return { pos: [p[3 * s] + o * m[0], p[3 * s + 1] + o * m[3], p[3 * s + 2] + o * m[6]], mat: m };
  }

  private error(target: Vec3, yaw: number, q: number[]): { e: number[]; pos: Vec3; up: number } {
    const { pos, mat } = this.fk(q);
    // desired columns: x* jaw-closing direction, y* up (tips point down), z* = x* × y*
    const xs = [-Math.sin(yaw), Math.cos(yaw), 0];
    const ys = [0, 0, 1];
    const zs = [Math.cos(yaw), Math.sin(yaw), 0];
    const col = (j: number) => [mat[j], mat[3 + j], mat[6 + j]];
    const er = [0, 0, 0];
    for (const [c, t] of [[col(0), xs], [col(1), ys], [col(2), zs]] as const) {
      er[0] += 0.5 * (c[1] * t[2] - c[2] * t[1]);
      er[1] += 0.5 * (c[2] * t[0] - c[0] * t[2]);
      er[2] += 0.5 * (c[0] * t[1] - c[1] * t[0]);
    }
    // `up` = world-z component of site +y (1 when the tips point straight down)
    return { e: [target[0] - pos[0], target[1] - pos[1], target[2] - pos[2], er[0], er[1], er[2]], pos, up: mat[7] };
  }

  solve(target: Vec3, yaw: number, seed: number[], maxIter = 200): IkResult {
    const q = seed.slice(0, 5).map((v, i) => Math.min(this.hi[i], Math.max(this.lo[i], v)));
    const n = 5;
    let last = this.error(target, yaw, q);
    for (let it = 0; it < maxIter; it++) {
      const e = last.e;
      const posErr = Math.hypot(e[0], e[1], e[2]);
      const rotErr = Math.hypot(e[3], e[4], e[5]);
      if (posErr < POS_TOL * 0.5 && rotErr < ROT_TOL * 0.5) break;
      // Jacobian at the current q (fk already ran kinematics; comPos for cdof)
      this.mj.mj_comPos(this.model, this.data);
      this.mj.mj_jacSite(this.model, this.data, this.jacp, this.jacr, this.site);
      const jp = this.jacp.GetView();
      const jr = this.jacr.GetView();
      // grasp point = site + offset * site_x, so v = v_site + w x (offset * site_x)
      const sm = this.data.site_xmat;
      const ox = [this.offset * sm[9 * this.site], this.offset * sm[9 * this.site + 3], this.offset * sm[9 * this.site + 6]];
      const J: number[][] = [[], [], [], [], [], []];
      for (const c of this.dadr) {
        const w = [jr[c], jr[this.nv + c], jr[2 * this.nv + c]];
        const cr = [w[1] * ox[2] - w[2] * ox[1], w[2] * ox[0] - w[0] * ox[2], w[0] * ox[1] - w[1] * ox[0]];
        for (let r = 0; r < 3; r++) J[r].push(jp[r * this.nv + c] + cr[r]);
        for (let r = 0; r < 3; r++) J[3 + r].push(ROT_WEIGHT * w[r]);
      }
      const ew = [e[0], e[1], e[2], ROT_WEIGHT * e[3], ROT_WEIGHT * e[4], ROT_WEIGHT * e[5]];
      // (JᵀJ + λ²I) dq = Jᵀ e
      const lambda2 = 1e-4;
      const A: number[][] = Array.from({ length: n }, (_, i) =>
        Array.from({ length: n }, (_, j) => J.reduce((s, row) => s + row[i] * row[j], 0) + (i === j ? lambda2 : 0)),
      );
      const b = Array.from({ length: n }, (_, i) => J.reduce((s, row, r) => s + row[i] * ew[r], 0));
      const dq = solveLinear(A, b);
      const maxStep = Math.max(...dq.map(Math.abs));
      const scale = maxStep > 0.25 ? 0.25 / maxStep : 1;
      for (let i = 0; i < n; i++) q[i] = Math.min(this.hi[i], Math.max(this.lo[i], q[i] + scale * dq[i]));
      last = this.error(target, yaw, q);
    }
    const e = last.e;
    const posErr = Math.hypot(e[0], e[1], e[2]);
    const rotErr = Math.hypot(e[3], e[4], e[5]);
    // The cross-product error also vanishes for any half-turn away from the
    // target (e.g. a tilted gripper), so check that the tips really point down.
    return { q, posErr, rotErr, ok: posErr < POS_TOL && rotErr < ROT_TOL && last.up > UP_MIN, reached: last.pos };
  }

  /**
   * Seed table for the planar sub-problem: the arm's pitch joints share one
   * axis, so a solution at azimuth 0 rotated by the base angle (with the wrist
   * roll counter-rotated) solves the same (r, z) at any azimuth. Built once by
   * continuation along r; also gives the workspace map.
   */
  table(): PlanarTable {
    if (planarCache) return planarCache;
    const shipped = loadIkSeeds(loadRobotFiles().key);
    if (shipped) return (planarCache = shipped);
    process.stderr.write("[benchtop] building IK seed table (assets/ik-seeds.json missing or stale)...\n");
    const savedOffset = this.offset;
    this.offset = 0;
    const rs: number[] = [];
    const zs: number[] = [];
    for (let r = 0.03; r <= 0.34 + 1e-9; r += 0.01) rs.push(Math.round(r * 1000) / 1000);
    for (let z = 0.01; z <= 0.17 + 1e-9; z += 0.01) zs.push(Math.round(z * 1000) / 1000);
    const q: (number[] | null)[][] = [];
    const starts = [[0, -1.57, 1.57, 1.57, -1.57], [0, -1, 1, 1.4, -1.57], [0, -2.5, 2.6, 1.2, -1.57], [0, -0.6, 0.5, 1.6, -1.57]];
    for (const z of zs) {
      const row: (number[] | null)[] = [];
      let prev: number[] | null = null;
      for (const r of rs) {
        let found: IkResult | null = null;
        for (const s of prev ? [prev, ...starts] : starts) {
          const res = this.solve([r, 0, z], 0, s, prev && s === prev ? 60 : 120);
          if (res.ok) {
            found = res;
            break;
          }
        }
        row.push(found ? found.q.slice() : null);
        prev = found ? found.q.slice() : prev;
      }
      q.push(row);
    }
    planarCache = { rs, zs, q };
    this.offset = savedOffset;
    return planarCache;
  }

  private seedsFor(target: Vec3, yaw: number): number[][] {
    const t = this.table();
    const r = Math.hypot(target[0], target[1]);
    const az = Math.atan2(target[1], target[0]);
    const cands: { d: number; q: number[] }[] = [];
    t.zs.forEach((z, i) =>
      t.rs.forEach((rr, j) => {
        const q = t.q[i][j];
        if (q) cands.push({ d: Math.hypot(rr - r, (z - target[2]) * 1.5), q });
      }),
    );
    cands.sort((a, b) => a.d - b.d);
    const out: number[][] = [];
    for (const c of cands.slice(0, 3)) {
      let roll = c.q[4] + (yaw - az);
      while (roll > this.hi[4]) roll -= 2 * Math.PI;
      while (roll < this.lo[4]) roll += 2 * Math.PI;
      out.push([az, c.q[1], c.q[2], c.q[3], roll]);
    }
    return out;
  }

  /**
   * Best solution over several seeds and both equivalent yaws (the jaw line is
   * symmetric under a half turn). Prefers converged solutions closest to `current`.
   */
  solveBest(target: Vec3, yaw: number, current: number[]): IkResult {
    let best: IkResult | null = null;
    let bestCost = Infinity;
    for (const y of [yaw, yaw + Math.PI, yaw - Math.PI]) {
      for (const s of [current, ...this.seedsFor(target, y)]) {
        const r = this.solve(target, y, s, 120);
        const motion = Math.max(...r.q.map((v, i) => Math.abs(v - current[i])));
        const cost = (r.ok ? 0 : 1000 + 1000 * r.posErr + 10 * r.rotErr) + motion;
        if (cost < bestCost) {
          bestCost = cost;
          best = r;
        }
        if (r.ok && motion < 0.6) return r;
      }
    }
    return best!;
  }

  /** rmin/rmax of top-down reach for each tabulated height. */
  workspace(): { z: number; rmin: number; rmax: number }[] {
    const t = this.table();
    return t.zs
      .map((z, i) => {
        const ok = t.rs.filter((_, j) => t.q[i][j]);
        return { z, rmin: ok.length ? Math.min(...ok) : NaN, rmax: ok.length ? Math.max(...ok) : NaN };
      })
      .filter((s) => !Number.isNaN(s.rmin));
  }
}

export interface PlanarTable {
  rs: number[];
  zs: number[];
  q: (number[] | null)[][];
}
let planarCache: PlanarTable | null = null;

function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / d;
      for (let k2 = c; k2 <= n; k2++) M[r][k2] -= k * M[c][k2];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-12));
}
