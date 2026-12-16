#!/usr/bin/env node
// A scripted "agent" that solves the stack task through MCP tool calls only:
// it starts benchtop-mcp over stdio with the official SDK client, reads the
// task and the state, plans a top-down pick and place, and asks check_task.
//
//   node examples/solve-stack.mjs [--seed 3] [--views] [--server "node dist/cli.js"]
//
// --views also asks for overhead, wrist and front camera images (rendered by an
// open viewer tab, or headless Chrome/Chromium). Add --open to the server
// command to watch it live: --server "node dist/cli.js --open"
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

/** Call a tool, print one line, return the parsed JSON body (throws on tool errors). */
export function caller(client, log = console.log) {
  return async function call(name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content.find((c) => c.type === "text")?.text ?? "{}";
    const body = JSON.parse(text);
    const short = JSON.stringify(args);
    log(`${res.isError ? "x" : "-"} ${name}(${short === "{}" ? "" : short})${res.isError ? `  -> ${body.error}: ${body.message}` : ""}`);
    if (res.isError) throw Object.assign(new Error(body.message), { body });
    return { body, res };
  };
}

export async function solveStack(client, { seed = 3, views = false, log = console.log } = {}) {
  const call = caller(client, log);
  const { body: task } = await call("start_task", { task_id: "stack", seed });
  log(`task: ${task.instruction}`);
  const [, topId, baseId] = /Stack block "(\w+)" on top of block "(\w+)"/.exec(task.instruction);

  const { body: state } = await call("get_state");
  const find = (id) => state.objects.find((o) => o.id === id);
  const top = find(topId);
  const base = find(baseId);

  // a cube's yaw is only defined modulo 90 deg; grip with the equivalent closest to 0
  const gripYaw = (deg) => Math.round(((((deg + 45) % 90) + 90) % 90) - 45);
  const clearZ = 0.075;
  const width = Math.round((top.size_m[1] + 0.016) * 1000) / 1000;
  const images = {};
  const look = async (camera) => {
    if (!views) return;
    const { res } = await call("get_camera_view", { camera });
    images[camera] = res.content.find((c) => c.type === "image")?.data;
  };

  await look("overhead");
  await call("gripper", { action: "open", width });
  await call("move_arm_to", { x: top.pos[0], y: top.pos[1], z: clearZ, yaw_deg: gripYaw(top.yaw_deg) });
  await call("move_arm_to", { x: top.pos[0], y: top.pos[1], z: Math.max(0.016, top.pos[2]), yaw_deg: gripYaw(top.yaw_deg), speed: 0.06 });
  const { body: grip } = await call("gripper", { action: "close" });
  if (grip.holding !== topId) throw new Error(`expected to hold ${topId}, got ${grip.holding}`);
  await look("wrist");
  await call("move_arm_to", { x: top.pos[0], y: top.pos[1], z: clearZ, yaw_deg: gripYaw(top.yaw_deg) });

  // place: the grasp point sits at the top block's centre once it rests on the base
  const placeZ = base.pos[2] + base.size_m[2] / 2 + top.size_m[2] / 2 + 0.003;
  await call("move_arm_to", { x: base.pos[0], y: base.pos[1], z: clearZ, yaw_deg: gripYaw(base.yaw_deg) });
  await call("move_arm_to", { x: base.pos[0], y: base.pos[1], z: placeZ, yaw_deg: gripYaw(base.yaw_deg), speed: 0.05 });
  await call("gripper", { action: "open", width });
  // lift clear. Top-down reach at z 0.09 is only about 0.13-0.20 m from the base axis, so for a
  // base further out the lift is refused: take the closest reachable point the error suggests
  await call("move_arm_to", { x: base.pos[0], y: base.pos[1], z: 0.09, yaw_deg: gripYaw(base.yaw_deg) }).catch((e) => {
    const p = e.body?.closest_reachable;
    if (e.body?.error !== "unreachable" || !p) throw e;
    return call("move_arm_to", { x: p[0], y: p[1], z: p[2], yaw_deg: gripYaw(base.yaw_deg) });
  });
  // park to the arm's left so the stack is in plain view
  await call("move_arm_to", { x: 0.1, y: 0.15, z: 0.085 });
  await call("wait", { seconds: 0.5 });
  await look("front");

  const { body: score } = await call("check_task");
  return { score, images };
}

/**
 * Environment for a server started by these examples. The MCP SDK passes only a
 * short allow-list (HOME, PATH, ...) to a stdio server, so without this a
 * BENCHTOP_OUT or TMPDIR set in your shell never reached it and every render
 * landed in the OS temp directory.
 */
export function serverEnv() {
  const keep = Object.entries(process.env).filter(([k]) => k.startsWith("BENCHTOP_") || ["TMPDIR", "TEMP", "TMP"].includes(k));
  return { ...getDefaultEnvironment(), ...Object.fromEntries(keep) };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const arg = (name, dflt) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : dflt;
  };
  const [cmd, ...cmdArgs] = arg("--server", `node ${join(root, "dist", "cli.js")}`).split(" ");
  const transport = new StdioClientTransport({ command: cmd, args: cmdArgs, env: serverEnv(), stderr: "inherit" });
  const client = new Client({ name: "solve-stack", version: "1.0.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log(`server offers ${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`);
  const { score } = await solveStack(client, { seed: Number(arg("--seed", "3")), views: process.argv.includes("--views") });
  console.log(JSON.stringify(score, null, 2));
  await client.close();
  process.exit(score.success ? 0 : 1);
}
