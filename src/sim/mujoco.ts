// Loads the official MuJoCo WebAssembly build (@mujoco/mujoco, Apache-2.0).
// Emscripten's default print goes to stdout, which would corrupt the MCP
// stdio stream, so both channels are routed to stderr.
import loadMujoco from "@mujoco/mujoco";

export type Mujoco = Awaited<ReturnType<typeof loadMujoco>>;
// The bindings type most handles as `any`; these aliases keep call sites readable.
export type MjModel = InstanceType<Mujoco["MjModel"]> & Record<string, any>;
export type MjData = InstanceType<Mujoco["MjData"]> & Record<string, any>;

let pending: Promise<Mujoco> | null = null;

export function getMujoco(): Promise<Mujoco> {
  if (!pending) {
    pending = loadMujoco({
      print: (s: string) => process.stderr.write(`[mujoco] ${s}\n`),
      printErr: (s: string) => process.stderr.write(`[mujoco] ${s}\n`),
    }) as Promise<Mujoco>;
  }
  return pending;
}

// mjtObj values used with mj_name2id / mj_id2name.
export const OBJ = { body: 1, joint: 3, geom: 5, site: 6, camera: 7, actuator: 19 } as const;
// mjtGeom values.
export const GEOM = { plane: 0, hfield: 1, sphere: 2, capsule: 3, ellipsoid: 4, cylinder: 5, box: 6, mesh: 7 } as const;
