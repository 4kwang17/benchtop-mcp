// MCP tool surface. Every tool call is serialised (one physics world), logged
// to the viewer's lab notebook, and answered with compact JSON an LLM can read.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SimError, World } from "./sim/world.ts";
import { TaskRunner, TASKS, type Observe } from "./sim/tasks.ts";
import { HOME_QPOS, TCP_TO_TIP } from "./sim/robot.ts";
import { ViewerHub } from "./viewer/hub.ts";
import { HeadlessRenderer, NO_BROWSER_HELP, openInBrowser } from "./viewer/headless.ts";

export const VERSION = "0.1.0";

const FRAME =
  "World frame: metres, origin on the plate surface at the arm's base-rotation axis; +X straight ahead of the arm, +Y to the arm's left, +Z up. The plate top is z=0.";

const INSTRUCTIONS = `benchtop: a MuJoCo-simulated SO-ARM100 desk arm with a two-jaw gripper on a granite plate.
${FRAME}
The grasp point ("tcp") is the centre between the jaws, ${TCP_TO_TIP * 1000} mm above the fingertips; the gripper always points straight down in move_arm_to.
Reach (top-down): roughly 0.06-0.27 m from the base axis near the plate, shrinking to 0.13-0.20 m at z=0.09; base rotation +/-110 deg. Above z~0.10 the gripper cannot point down.
Typical pick: gripper open (width ~0.045) -> move_arm_to above the block (z 0.07) with yaw_deg = block yaw -> move_arm_to down to the block centre z (min 0.014) -> gripper close -> move_arm_to up -> move over the target -> lower -> gripper open.
Time only advances during tool calls, so a seed plus the same calls gives the same result on the same Node.js version (other versions can differ). Errors (unreachable, collision, below_bench...) explain how to recover.
Use get_state for exact poses and get_camera_view (overhead | front | wrist) to look. Tasks: list_tasks, start_task, check_task.`;

/** Joint angles (deg) for set_joints preset "park": folded up and back, clear of the overhead view of the plate. */
const PARK_DEG = { Rotation: 0, Pitch: -170, Elbow: 30, Wrist_Pitch: 0, Wrist_Roll: -90 };

const CAMERA_CONVENTION =
  "Pinhole model shared by all cameras. pos: optical centre (world metres). xmat: row-major 3x3 rotation whose columns are the camera's x (image right), y (image up) and z axes in world coordinates; the camera looks along -z. For an image of width x height pixels, f = (height / 2) / tan(fovy_deg / 2) pixels (square pixels, principal point at the image centre). A world point p maps to (xc, yc, zc) = xmat^T (p - pos) and to u = width / 2 + f * xc / -zc, v = height / 2 - f * yc / -zc, where (u, v) are measured from the top-left corner of the image and pixel (i, j) covers u in [i, i + 1], v in [j, j + 1].";

/** Camera models for a camera-mode task, read from the compiled MuJoCo cameras. */
function cameraModels(w: World): Record<string, unknown> {
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const out: Record<string, unknown> = { convention: CAMERA_CONVENTION };
  for (const name of ["overhead", "front", "wrist"]) {
    const c = w.cameraPose(name);
    out[name] = { pos: c.pos.map(r6), xmat: c.mat.map(r6), fovy_deg: r6(c.fovy), ...(name === "wrist" ? { note: "rides on the gripper; this is its pose at start_task" } : {}) };
  }
  return out;
}

export interface ServerOptions {
  port: number;
  open: boolean;
  outDir?: string;
}

export function createBenchtop(opts: ServerOptions) {
  const hub = new ViewerHub();
  const headless = new HeadlessRenderer();
  const tasks = new TaskRunner();
  const outDir = opts.outDir ?? process.env.BENCHTOP_OUT ?? join(tmpdir(), "benchtop-mcp");
  let callCount = 0;
  let viewCount = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const speed = Number(process.env.BENCHTOP_SPEED ?? "1");
  const world = World.create({
    frame: (f) => hub.broadcastFrame(f),
    rebuilt: () => hub.broadcastScene(),
    pace: () => (hub.viewerCount() > 0 ? speed : 0),
  }).then((w) => {
    hub.attach(w);
    return w;
  });
  const ready = Promise.all([world, hub.start(opts.port)]).then(([w, url]) => {
    process.stderr.write(`[benchtop] viewer at ${url}\n`);
    if (opts.open) openInBrowser(url).catch((e) => process.stderr.write(`[benchtop] ${e.message}\n`));
    return w;
  });
  ready.catch((e) => process.stderr.write(`[benchtop] startup failed: ${e?.stack ?? e}\n`));

  const server = new McpServer({ name: "benchtop", version: VERSION }, { instructions: INSTRUCTIONS });

  const fmtArgs = (a: Record<string, unknown>) =>
    Object.entries(a)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
      .join(", ");

  type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
  type Handler<A> = (w: World, args: A) => Promise<{ result: unknown; summary: string; extra?: Content[] }>;

  function tool<A extends Record<string, unknown>>(name: string, description: string, schema: z.ZodRawShape, handler: Handler<A>, readOnly = false) {
    server.registerTool(
      name,
      { description, inputSchema: schema, annotations: { readOnlyHint: readOnly, openWorldHint: false } },
      async (args: any) => {
        const run = async () => {
          const w = await ready;
          const n = ++callCount;
          const t = w.data.time;
          try {
            const { result, summary, extra } = await handler(w, args as A);
            hub.setMeta({ held: w.held, target: w.lastTarget, task: tasks.current ? { id: tasks.current.id, instruction: tasks.current.instruction } : null });
            hub.log({ n, tool: name, args: fmtArgs(args), ok: true, summary, t, wall: new Date().toISOString() });
            const content: Content[] = [];
            if (extra) content.push(...extra);
            content.push({ type: "text", text: typeof result === "string" ? result : JSON.stringify(result) });
            return { content };
          } catch (e) {
            const err = e instanceof SimError ? e : new SimError("internal", (e as Error)?.message ?? String(e));
            hub.setMeta({ held: w.held, target: w.lastTarget });
            hub.log({ n, tool: name, args: fmtArgs(args), ok: false, summary: `${err.code}: ${err.message}`, t, wall: new Date().toISOString() });
            const body: Record<string, unknown> = { error: err.code, message: err.message, ...err.details };
            return { content: [{ type: "text" as const, text: JSON.stringify(body) }], isError: true };
          }
        };
        const p = queue.then(run, run);
        queue = p.catch(() => {});
        return p;
      },
    );
  }

  const num = (lo: number, hi: number) => z.number().min(lo).max(hi);
  const TASK_EDIT_NOTE = "While a task is running this returns error task_active (call reset_scene to leave the task).";
  /** Scene edits would let a score be reached without moving the arm. */
  const noSceneEdits = () => {
    if (tasks.current) throw new SimError("task_active", `task "${tasks.current.id}" is running, so objects cannot be added or removed (the score must come from arm actions); call reset_scene to leave the task`);
  };
  /** A camera-mode episode ends at its first check_task. */
  const episodeLive = () => {
    if (tasks.over) throw new SimError("episode_over", "this camera-mode episode ended at its first check_task (check_task repeats that result); call start_task for a new episode or reset_scene to leave the task");
  };
  const cameraMode = () => tasks.current?.observe === "camera";
  const fmt = (v: number) => v.toFixed(3);

  // ------------------------------------------------------------------ tools --

  tool<{}>(
    "open_viewer",
    "Open the live 3D viewer (a local page served on 127.0.0.1) in the user's browser, preferring Chrome. The viewer mirrors the simulation in real time and keeps a lab-notebook log of every tool call. Optional: the simulation runs headless without it. While a viewer tab is open, motions play at wall-clock speed so the user can watch.",
    {},
    async () => {
      const how = await openInBrowser(hub.url);
      return { result: { url: hub.url, opened_with: how, viewers_connected: hub.viewerCount() }, summary: `opened ${hub.url}` };
    },
  );

  tool<{ seed?: number }>(
    "reset_scene",
    `Clear every object and fixture, return the arm to its home pose (gripper pointing down above x~0.19, z~0.08) and set time to 0. The seed drives random choices such as spawn_object without x/y. ${FRAME}`,
    { seed: z.number().int().min(0).max(2 ** 31).optional().describe("RNG seed for reproducible random placement (default 0)") },
    async (w, a) => {
      tasks.clear();
      w.reset(a.seed ?? 0);
      return { result: { ok: true, seed: w.seed, state: w.state() }, summary: `scene cleared, seed ${w.seed}` };
    },
  );

  tool<{ shape: "box" | "cylinder" | "sphere"; color: string; size?: number[]; x?: number; y?: number; z?: number; yaw_deg?: number; id?: string }>(
    "spawn_object",
    `Place a rigid object on the plate (or drop it from a height). Returns its id and pose after a 0.3 s settle. Blocks the gripper can hold are 15-60 mm across the jaw axis; the jaws open to about 0.095 m. ${FRAME} Reachable floor area: 0.06-0.27 m from the origin, within +/-110 deg of +X. Errors: off_bench, collision (overlaps another object or the robot base), bad_size. ${TASK_EDIT_NOTE}`,
    {
      shape: z.enum(["box", "cylinder", "sphere"]).describe("box, upright cylinder, or sphere"),
      color: z.string().describe("red, orange, yellow, green, blue, purple, white, black, brass, or a hex code like #3366cc"),
      size: z.array(num(0.01, 0.08)).min(1).max(3).optional().describe("metres. box: [x, y, z] (one value = cube; default 0.03 cube); cylinder: [diameter, height] (default [0.03, 0.04]); sphere: [diameter] (default 0.035)"),
      x: num(-0.2, 0.5).optional().describe("centre x in metres; omit x and y to let the seeded RNG pick a free reachable spot"),
      y: num(-0.35, 0.35).optional().describe("centre y in metres"),
      z: num(0, 0.3).optional().describe("centre height in metres; default rests it on the plate"),
      yaw_deg: num(-180, 180).optional().describe("rotation about +Z in degrees (default 0)"),
      id: z.string().optional().describe("custom id (letters, digits, _); default is <colour>_<n>"),
    },
    async (w, a) => {
      noSceneEdits();
      const spec = w.spawnObject(a);
      await w.settle();
      const pose = w.objectPose(spec.id);
      const result = { id: spec.id, shape: spec.shape, size_m: spec.size, color: spec.color, pos: pose.pos.map((v) => +v.toFixed(4)), yaw_deg: +((pose.yaw * 180) / Math.PI).toFixed(1) };
      return { result, summary: `${spec.id} (${spec.shape} ${spec.size.map((v) => Math.round(v * 1000)).join("x")} mm) at (${fmt(pose.pos[0])}, ${fmt(pose.pos[1])})` };
    },
  );

  tool<{ id: string }>(
    "remove_object",
    `Delete an object from the scene by id (see get_state for ids). Fixtures created by tasks cannot be removed. ${TASK_EDIT_NOTE}`,
    { id: z.string().describe("object id, e.g. red_1") },
    async (w, a) => {
      noSceneEdits();
      w.removeObject(a.id);
      return { result: { ok: true, removed: a.id, remaining: [...w.objects.keys()] }, summary: `removed ${a.id}` };
    },
  );

  tool<{}>(
    "get_state",
    `Read the full simulation state without advancing time: arm joint angles and limits (deg), grasp-point pose (tcp x/y/z, yaw_deg, pointing_down), gripper opening and the held object, every object's pose/size/colour with what it rests on and which zone or bin contains it, fixtures (zones, bins, walls), active contact pairs with forces, and the current task. ${FRAME}`,
    {},
    async (w) => {
      const s = w.state() as Record<string, unknown>;
      if (tasks.current) s.task = { id: tasks.current.id, seed: tasks.current.seed, instruction: tasks.current.instruction, ...(cameraMode() ? { observe: "camera" } : {}) };
      s.workspace = { r_min: w.workspace.rmin, r_max: w.workspace.rmax, z_min: w.workspace.zmin, base_yaw_range_deg: w.workspace.yawRange };
      s.viewer = { url: hub.url, tabs_connected: hub.viewerCount() };
      return { result: s, summary: `${w.objects.size} objects, holding ${w.held ?? "nothing"}` };
    },
    true,
  );

  tool<{ x: number; y: number; z: number; yaw_deg?: number; speed?: number; path?: "auto" | "linear" | "joint" }>(
    "move_arm_to",
    `Move the grasp point (centre between the jaws, ${TCP_TO_TIP * 1000} mm above the fingertips) to (x, y, z) with the gripper pointing straight down, using inverse kinematics; blocks until the motion finishes. yaw_deg sets the jaw-closing direction: 0 = jaws close along the Y axis (they grip faces whose normals point along +/-Y); to grip a box rotated by yaw θ use yaw_deg=θ (any equivalent θ±180 is chosen automatically). The grasp point is the centre of the jaws' current opening, so open the gripper first, then move. ${FRAME} Errors: below_bench (z < ${(TCP_TO_TIP + 0.002).toFixed(3)}), unreachable (with the reason, the closest reachable point and the reach-by-height table), collision (the arm stops where it touched something; it ignores the held object).`,
    {
      x: num(-0.4, 0.6).describe("target x in metres"),
      y: num(-0.5, 0.5).describe("target y in metres"),
      z: num(-0.1, 0.5).describe(`target height of the grasp point in metres; >= ${(TCP_TO_TIP + 0.002).toFixed(3)}. For a block resting on the plate use its centre z.`),
      yaw_deg: num(-360, 360).optional().describe("jaw-closing direction in degrees (default 0)"),
      speed: num(0.02, 0.4).optional().describe("tcp speed in m/s (default 0.12)"),
      path: z.enum(["auto", "linear", "joint"]).optional().describe("auto (default): straight-line tcp path when possible, else joint interpolation; linear: straight line or error; joint: interpolate joint angles"),
    },
    async (w, a) => {
      episodeLive();
      const r = await w.moveArmTo(a.x, a.y, a.z, a.yaw_deg ?? 0, { speed: a.speed, path: a.path });
      return { result: r, summary: `tcp (${fmt(r.tcp.x)}, ${fmt(r.tcp.y)}, ${fmt(r.tcp.z)}) yaw ${r.tcp.yaw_deg} in ${r.duration_s}s${r.holding ? `, holding ${r.holding}` : ""}` };
    },
  );

  tool<{ joints?: Record<string, number>; preset?: "home" | "park"; speed_deg_s?: number }>(
    "set_joints",
    "Drive arm joints directly to absolute angles in degrees (joint interpolation, blocks until done). Joints: Rotation (base yaw, +/-110), Pitch (shoulder, -190..10), Elbow (-10..180), Wrist_Pitch (+/-95), Wrist_Roll (+/-160). Aliases: base, shoulder, elbow, wrist_pitch, wrist_roll. Unlisted joints keep their angle. preset='home' returns to the start pose; preset='park' folds the arm up behind the base, out of the overhead camera's view of the reachable plate (lift the gripper clear of objects first). Errors: joint_limit, unknown_joint, collision.",
    {
      joints: z.record(z.string(), num(-360, 360)).optional().describe('e.g. {"Rotation": 30, "Elbow": 80}'),
      preset: z.enum(["home", "park"]).optional().describe("home = gripper down above (0.19, 0, 0.08); park = arm folded up behind the base, out of the overhead camera's view of the reachable plate"),
      speed_deg_s: num(10, 180).optional().describe("max joint speed (default 90 deg/s)"),
    },
    async (w, a) => {
      episodeLive();
      let joints = a.joints ?? {};
      if (a.preset === "park") joints = { ...PARK_DEG };
      if (a.preset === "home") joints = { Rotation: (HOME_QPOS[0] * 180) / Math.PI, Pitch: (HOME_QPOS[1] * 180) / Math.PI, Elbow: (HOME_QPOS[2] * 180) / Math.PI, Wrist_Pitch: (HOME_QPOS[3] * 180) / Math.PI, Wrist_Roll: (HOME_QPOS[4] * 180) / Math.PI };
      if (Object.keys(joints).length === 0) throw new SimError("bad_args", "give joints or preset");
      const r = await w.setJoints(joints, a.speed_deg_s);
      return { result: r, summary: `joints set; tcp (${fmt(r.tcp.x)}, ${fmt(r.tcp.y)}, ${fmt(r.tcp.z)})` };
    },
  );

  tool<{ action: "open" | "close"; width?: number }>(
    "gripper",
    "Open the jaws to a width, or close them. close squeezes until the jaws stall and reports `holding` = the object gripped between both jaws (or null: 'closed on nothing'). open with an object held releases it. The SO-ARM100 has one fixed and one swinging jaw, so opening shifts the grasp point slightly toward the swinging jaw; move_arm_to accounts for that.",
    {
      action: z.enum(["open", "close"]),
      width: num(0, 0.095).optional().describe("opening in metres for action=open (default 0.05). Use block width + ~15 mm."),
    },
    async (w, a) => {
      episodeLive();
      const r = await w.gripper(a.action === "close" ? "close" : "width", a.width);
      return { result: r, summary: `${a.action}${a.width ? ` ${a.width} m` : ""}: opening ${(Number(r.opening_m) * 1000).toFixed(0)} mm${r.holding ? `, holding ${r.holding}` : ""}` };
    },
  );

  tool<{ seconds: number }>(
    "wait",
    "Advance simulation time with the arm holding its pose (e.g. to let a released object settle). Returns the new time.",
    { seconds: num(0.01, 10).describe("seconds of simulated time") },
    async (w, a) => {
      episodeLive();
      await w.wait(a.seconds);
      return { result: { time_s: +w.data.time.toFixed(3), holding: w.held }, summary: `waited ${a.seconds}s` };
    },
  );

  tool<{ camera: "overhead" | "front" | "wrist"; width?: number; height?: number; annotate?: boolean }>(
    "get_camera_view",
    "Render a PNG from a simulated camera and return it as an image. overhead: looks straight down at the workspace (image up = +X, image right = -Y); front: faces the arm from +X; wrist: rides on the gripper looking down past the jaws. Rendered by the open viewer tab, or by a hidden headless Chromium page if none is open (needs Chrome/Chromium or `npx playwright install chromium`). annotate=true overlays object ids, a 50 mm scale bar and the axes; set false for raw pixels (perception benchmarks). Also saved to disk; the path is in the text result. Does not advance time.",
    {
      camera: z.enum(["overhead", "front", "wrist"]),
      width: z.number().int().min(64).max(1280).optional().describe("pixels (default 640)"),
      height: z.number().int().min(64).max(960).optional().describe("pixels (default 480)"),
      annotate: z.boolean().optional().describe("overlay ids and scale (default true)"),
    },
    async (w, a) => {
      const width = a.width ?? 640, height = a.height ?? 480;
      if (!hub.hasRenderer()) {
        try {
          await headless.ensure(hub.url, (ms) => hub.waitForClient("any", ms));
        } catch (e) {
          throw new SimError("no_renderer", (e as Error).message || NO_BROWSER_HELP);
        }
      }
      const via = hub.rendererRole() === "viewer" ? "viewer tab" : `headless (${headless.info})`;
      const cam = { name: a.camera, ...w.cameraPose(a.camera) };
      // camera mode: raw pixels only (annotations would label object positions)
      const raw = cameraMode();
      const png = await hub.render({ camera: cam, width, height, annotate: raw ? false : (a.annotate ?? true) });
      mkdirSync(outDir, { recursive: true });
      const file = join(outDir, `view-${String(++viewCount).padStart(4, "0")}-${a.camera}.png`);
      writeFileSync(file, png);
      return {
        result: { camera: a.camera, width, height, ...(raw ? { annotate: false } : {}), rendered_by: via, saved_to: file, time_s: +w.data.time.toFixed(3) },
        summary: `${a.camera} view ${width}x${height}`,
        extra: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }],
      };
    },
    true,
  );

  tool<{}>(
    "list_tasks",
    "List the benchmark tasks. Each task resets the scene to a seeded layout and is scored by check_task.",
    {},
    async () => ({ result: { tasks: tasks.list() }, summary: `${TASKS.length} tasks` }),
    true,
  );

  tool<{ task_id: string; seed?: number; observe?: Observe }>(
    "start_task",
    "Reset the scene and lay out a task (deterministic per seed). Returns the instruction, the objects and fixtures, and the full state. Then act with the other tools and call check_task.",
    {
      task_id: z.enum(TASKS.map((t) => t.id) as [string, ...string[]]).describe(TASKS.map((t) => `${t.id}: ${t.summary}`).join(" | ")),
      seed: z.number().int().min(0).max(2 ** 31).optional().describe("layout seed (default 0)"),
      observe: z
        .enum(["state", "camera"])
        .optional()
        .describe(
          "state (default): get_state reports every object's pose. camera: a perception test. Object entries carry only id, shape, color, size_m and held (fixtures keep their poses), collision errors omit the contact point, get_camera_view returns raw unannotated pixels, and the result includes each camera's pose, fovy and pixel convention for projecting pixels onto the plate. set_joints preset 'park' clears the overhead view. The first check_task ends the episode: motion tools then return episode_over and check_task repeats its result.",
        ),
    },
    async (w, a) => {
      const observe = a.observe ?? "state";
      const cur = await tasks.start(w, a.task_id, a.seed ?? 0, callCount, observe);
      const summary = `task ${cur.id} (seed ${cur.seed}${observe === "camera" ? ", camera only" : ""}): ${cur.instruction}`;
      if (observe === "state") return { result: { task: cur.id, seed: cur.seed, instruction: cur.instruction, state: w.state() }, summary };
      return { result: { task: cur.id, seed: cur.seed, observe, instruction: cur.instruction, cameras: cameraModels(w), state: w.state() }, summary };
    },
  );

  tool<{}>(
    "check_task",
    "Score the running task without changing anything: success, score in [0, 1], each criterion with a measured detail (e.g. offset in mm), and metrics (sim time, tool calls, collisions, drops since start_task).",
    {},
    async (w) => {
      const r = tasks.check(w, callCount);
      return { result: r, summary: `${r.task}: ${r.success ? "SUCCESS" : "not yet"}, score ${r.score}` };
    },
    true,
  );

  async function shutdown() {
    await headless.close();
    await hub.stop();
  }

  return { server, hub, ready, shutdown };
}
