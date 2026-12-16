// Regenerates assets/ik-seeds.json (planar IK seeds + workspace map) after the
// robot model or IK tolerances change:  node scripts/gen-ik-seeds.ts
import { writeFileSync, rmSync } from "node:fs";
import { getMujoco } from "../src/sim/mujoco.ts";
import { IkSolver } from "../src/sim/ik.ts";
import { IK_SEEDS_FILE, loadRobotFiles } from "../src/sim/robot.ts";

rmSync(IK_SEEDS_FILE, { force: true });
const mj = await getMujoco();
const robot = loadRobotFiles();
const vfs = new mj.MjVFS();
for (const m of robot.meshes) vfs.addBuffer(m.path, m.bytes);
const model = mj.MjModel.from_xml_string(robot.xml, vfs);
const ik = new IkSolver(mj, model as any);
const t0 = performance.now();
const table = ik.table();
const round = (v: number) => Math.round(v * 1e6) / 1e6;
const out = { key: robot.key, note: "planar top-down IK seeds for the SO-ARM100 at azimuth 0; regenerate with scripts/gen-ik-seeds.ts", table: { rs: table.rs, zs: table.zs, q: table.q.map((row) => row.map((q) => (q ? q.map(round) : null))) } };
writeFileSync(IK_SEEDS_FILE, JSON.stringify(out) + "\n");
console.log(`wrote ${IK_SEEDS_FILE} in ${(performance.now() - t0).toFixed(0)} ms`);
