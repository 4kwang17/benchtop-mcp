// The arm: MuJoCo Menagerie "trs_so_arm100" (SO-ARM100, Apache-2.0), shipped
// unmodified under assets/so_arm100. The edits below are applied in memory at
// load time and are listed in assets/so_arm100/NOTICE.md.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROBOT_DIR = join(PACKAGE_ROOT, "assets", "so_arm100");

/** Arm joints in kinematic order (all hinges), then the jaw. */
export const ARM_JOINTS = ["Rotation", "Pitch", "Elbow", "Wrist_Pitch", "Wrist_Roll"] as const;
export const JAW_JOINT = "Jaw";
/** Friendly aliases accepted by set_joints. */
export const JOINT_ALIASES: Record<string, string> = {
  base: "Rotation", base_yaw: "Rotation", rotation: "Rotation",
  shoulder: "Pitch", pitch: "Pitch",
  elbow: "Elbow",
  wrist_pitch: "Wrist_Pitch", wrist: "Wrist_Pitch",
  wrist_roll: "Wrist_Roll", roll: "Wrist_Roll",
  jaw: "Jaw", gripper: "Jaw",
};
/** Home pose (radians): gripper pointing straight down, ~0.2 m in front of the base. */
export const HOME_QPOS = [0, -1.57, 1.57, 1.57, -1.57, 0.3];

/** Distance from the grasp point (tcp site) down to the fingertips, metres. */
export const TCP_TO_TIP = 0.012;

export interface RobotFiles {
  xml: string;
  meshes: { path: string; bytes: Uint8Array }[];
  /** sha1 of the patched MJCF, keys the precomputed IK seed table */
  key: string;
}

export const IK_SEEDS_FILE = join(PACKAGE_ROOT, "assets", "ik-seeds.json");

/** Precomputed planar IK seeds (scripts/gen-ik-seeds.ts); null if missing or stale. */
export function loadIkSeeds(key: string): { rs: number[]; zs: number[]; q: (number[] | null)[][] } | null {
  if (!existsSync(IK_SEEDS_FILE)) return null;
  try {
    const j = JSON.parse(readFileSync(IK_SEEDS_FILE, "utf8"));
    return j.key === key ? j.table : null;
  } catch {
    return null;
  }
}

let cached: RobotFiles | null = null;

export function loadRobotFiles(): RobotFiles {
  if (cached) return cached;
  const raw = readFileSync(join(ROBOT_DIR, "so_arm100.xml"), "utf8");
  const meshes = readdirSync(join(ROBOT_DIR, "assets"))
    .filter((f) => f.toLowerCase().endsWith(".stl"))
    .sort()
    .map((f) => ({ path: `assets/${f}`, bytes: new Uint8Array(readFileSync(join(ROBOT_DIR, "assets", f))) }));
  const xml = patchRobotXml(raw);
  cached = { xml, meshes, key: createHash("sha1").update(xml).digest("hex") };
  return cached;
}

function mustReplace(xml: string, find: string | RegExp, repl: string): string {
  const out = xml.replace(find, repl);
  if (out === xml) throw new Error(`robot xml patch failed: ${String(find)}`);
  return out;
}

export function patchRobotXml(xml: string): string {
  // 1. Keyframes would have the wrong qpos size once blocks are added.
  xml = mustReplace(xml, /<keyframe>[\s\S]*?<\/keyframe>/, "");
  // 2. Mount the arm so the base yaw axis sits at the world origin and the
  //    arm reaches along +X (upstream it reaches along -Y).
  xml = mustReplace(
    xml,
    '<body name="Base" childclass="so_arm100">',
    '<body name="Base" childclass="so_arm100" pos="-0.0452 0 0" quat="0.70710678 0 0 0.70710678">',
  );
  // 3. Gravity compensation on the moving links (position servos then track
  //    to ~1 mm instead of sagging under their own weight).
  xml = xml.replace(/<body name="(Rotation_Pitch|Upper_Arm|Lower_Arm|Wrist_Pitch_Roll|Fixed_Jaw|Moving_Jaw)"/g, '<body name="$1" gravcomp="1"');
  // 4. A grasp-point site between the jaw pads and a wrist camera.
  xml = mustReplace(
    xml,
    '<body name="Moving_Jaw"',
    '<site name="tcp" pos="0 -0.095 0" size="0.003" rgba="1 0.6 0.1 0" group="5"/>\n' +
      '                <camera name="wrist" pos="0 -0.005 -0.055" xyaxes="-1 0 0 0 0.521 0.853" fovy="75"/>\n' +
      '                <body name="Moving_Jaw"',
  );
  return xml;
}
