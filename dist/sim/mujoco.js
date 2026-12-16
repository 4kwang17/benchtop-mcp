// Loads the official MuJoCo WebAssembly build (@mujoco/mujoco, Apache-2.0).
// Emscripten's default print goes to stdout, which would corrupt the MCP
// stdio stream, so both channels are routed to stderr.
import loadMujoco from "@mujoco/mujoco";
let pending = null;
export function getMujoco() {
    if (!pending) {
        pending = loadMujoco({
            print: (s) => process.stderr.write(`[mujoco] ${s}\n`),
            printErr: (s) => process.stderr.write(`[mujoco] ${s}\n`),
        });
    }
    return pending;
}
// mjtObj values used with mj_name2id / mj_id2name.
export const OBJ = { body: 1, joint: 3, geom: 5, site: 6, camera: 7, actuator: 19 };
// mjtGeom values.
export const GEOM = { plane: 0, hfield: 1, sphere: 2, capsule: 3, ellipsoid: 4, cylinder: 5, box: 6, mesh: 7 };
