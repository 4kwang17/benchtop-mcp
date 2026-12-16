// Scene description (bench, fixtures, loose objects) and the MJCF it compiles to.

export type Shape = "box" | "cylinder" | "sphere";

export interface ObjectSpec {
  id: string;
  shape: Shape;
  /** Full dimensions in metres: box [x, y, z]; cylinder [diameter, diameter, height]; sphere [d, d, d]. */
  size: [number, number, number];
  color: string;
  rgba: [number, number, number, number];
  /** Initial pose used the first time the object enters the model. */
  pos: [number, number, number];
  yaw: number;
  density: number;
}

export type FixtureKind = "zone" | "bin" | "wall";

export interface FixtureSpec {
  id: string;
  kind: FixtureKind;
  /** Centre on the bench (x, y). */
  pos: [number, number];
  /** Full outer dimensions [x, y, height]. Zones have height 0. */
  size: [number, number, number];
  yaw: number;
  color: string;
  rgba: [number, number, number, number];
  label: string;
}

/** Granite plate the arm stands on; top surface at z = 0. */
export const BENCH = { center: [0.13, 0, -0.025] as const, half: [0.31, 0.34, 0.025] as const };

export const COLORS: Record<string, [number, number, number, number]> = {
  red: [0.78, 0.16, 0.12, 1],
  orange: [0.93, 0.47, 0.1, 1],
  yellow: [0.95, 0.77, 0.12, 1],
  green: [0.22, 0.6, 0.28, 1],
  blue: [0.16, 0.36, 0.78, 1],
  purple: [0.52, 0.27, 0.66, 1],
  white: [0.92, 0.9, 0.86, 1],
  black: [0.12, 0.12, 0.13, 1],
  brass: [0.78, 0.62, 0.3, 1],
};

export function parseColor(input: string): { name: string; rgba: [number, number, number, number] } {
  const key = input.trim().toLowerCase();
  if (COLORS[key]) return { name: key, rgba: COLORS[key] };
  const m = /^#?([0-9a-f]{6})$/i.exec(key);
  if (m) {
    const n = parseInt(m[1], 16);
    return { name: `#${m[1].toLowerCase()}`, rgba: [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1] };
  }
  throw new Error(`unknown colour "${input}": use one of ${Object.keys(COLORS).join(", ")} or a hex code like #3366cc`);
}

const f = (v: number) => (Math.abs(v) < 1e-12 ? "0" : v.toFixed(5).replace(/\.?0+$/, ""));
const vec = (a: readonly number[]) => a.map(f).join(" ");

function yawQuat(yaw: number): string {
  return vec([Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)]);
}

export function objectGeomSize(o: ObjectSpec): string {
  if (o.shape === "box") return vec([o.size[0] / 2, o.size[1] / 2, o.size[2] / 2]);
  if (o.shape === "cylinder") return vec([o.size[0] / 2, o.size[2] / 2]);
  return vec([o.size[0] / 2]);
}

function fixtureXml(fx: FixtureSpec): string {
  const [sx, sy, sz] = fx.size;
  const rgba = vec(fx.rgba);
  const open = `<body name="fx_${fx.id}" pos="${vec([fx.pos[0], fx.pos[1], 0])}" quat="${yawQuat(fx.yaw)}">`;
  if (fx.kind === "zone") {
    // Painted on the plate: visual only, never collides.
    return `${open}<geom name="zone_${fx.id}" type="box" size="${vec([sx / 2, sy / 2, 0.0004])}" pos="0 0 0.0004" rgba="${rgba}" contype="0" conaffinity="0" group="1"/></body>`;
  }
  if (fx.kind === "wall") {
    return `${open}<geom name="wall_${fx.id}" type="box" size="${vec([sx / 2, sy / 2, sz / 2])}" pos="0 0 ${f(sz / 2)}" rgba="${rgba}" group="1" friction="0.6 0.005 0.0001"/></body>`;
  }
  // Bin: a floor tile plus four low walls.
  const t = 0.005;
  const parts = [
    `<geom name="bin_${fx.id}_floor" type="box" size="${vec([sx / 2, sy / 2, 0.0015])}" pos="0 0 0.0015" rgba="${rgba}" group="1"/>`,
    `<geom name="bin_${fx.id}_w0" type="box" size="${vec([sx / 2, t / 2, sz / 2])}" pos="${vec([0, sy / 2 - t / 2, sz / 2])}" rgba="${rgba}" group="1"/>`,
    `<geom name="bin_${fx.id}_w1" type="box" size="${vec([sx / 2, t / 2, sz / 2])}" pos="${vec([0, -sy / 2 + t / 2, sz / 2])}" rgba="${rgba}" group="1"/>`,
    `<geom name="bin_${fx.id}_w2" type="box" size="${vec([t / 2, sy / 2 - t, sz / 2])}" pos="${vec([sx / 2 - t / 2, 0, sz / 2])}" rgba="${rgba}" group="1"/>`,
    `<geom name="bin_${fx.id}_w3" type="box" size="${vec([t / 2, sy / 2 - t, sz / 2])}" pos="${vec([-sx / 2 + t / 2, 0, sz / 2])}" rgba="${rgba}" group="1"/>`,
  ];
  return `${open}${parts.join("")}</body>`;
}

function objectXml(o: ObjectSpec): string {
  const type = o.shape === "box" ? "box" : o.shape === "cylinder" ? "cylinder" : "sphere";
  return (
    `<body name="obj_${o.id}" pos="${vec(o.pos)}" quat="${yawQuat(o.yaw)}">` +
    `<freejoint name="obj_${o.id}"/>` +
    `<geom name="obj_${o.id}" type="${type}" size="${objectGeomSize(o)}" rgba="${vec(o.rgba)}" density="${f(o.density)}" ` +
    `friction="1 0.01 0.0002" condim="4" solref="0.004 1" group="1"/>` +
    `</body>`
  );
}

export function buildSceneXml(robotFile: string, fixtures: FixtureSpec[], objects: ObjectSpec[]): string {
  return `<mujoco model="benchtop">
  <include file="${robotFile}"/>
  <option timestep="0.002" integrator="implicitfast" cone="elliptic" impratio="10"/>
  <size memory="16M"/>
  <visual><global offwidth="1280" offheight="960"/></visual>
  <worldbody>
    <geom name="bench" type="box" size="${vec(BENCH.half)}" pos="${vec(BENCH.center)}" rgba="0.17 0.17 0.18 1" friction="0.9 0.005 0.0001" group="0"/>
    <camera name="overhead" pos="0.16 0 0.72" xyaxes="0 -1 0 1 0 0" fovy="40"/>
    <camera name="front" pos="0.7 0 0.36" xyaxes="0 1 0 -0.459 0 0.888" fovy="50"/>
    ${fixtures.map(fixtureXml).join("\n    ")}
    ${objects.map(objectXml).join("\n    ")}
  </worldbody>
</mujoco>`;
}
