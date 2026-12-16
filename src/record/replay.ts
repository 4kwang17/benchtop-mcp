// Replays a run's tool calls in a fresh in-process benchtop server and appends
// check_task. Because simulated time only advances inside tool calls, the same
// calls on the same build must give the same results; the appended check_task
// is the authoritative score for the episode.
//
// get_camera_view is re-executed against a stub renderer that answers with a
// blank 1x1 PNG. No browser is needed, pixels are not reproduced (they are not
// hashed either), and the server still validates the arguments and advances its
// tool-call counter exactly as it did live, which check_task reports.
// open_viewer would open a browser window, so it is replaced by list_tasks, a
// read-only call that advances the same counter; its result is not compared.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WebSocket } from "ws";
import { createBenchtop, VERSION } from "../server.ts";
import { CallRecorder, tapTransport, type RecordedCall } from "./tap.ts";
import { canonical, mujocoVersion, type CallRecord } from "./runfile.ts";

const BLANK_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

export interface ReplayResult {
  calls: RecordedCall[];
  /** body of the appended check_task, or null when it failed (e.g. no task was started) */
  check: any | null;
  check_error: string | null;
  wall_s: number;
  benchtop_version: string;
  node_version: string;
  mujoco_version: string | null;
}

export interface Divergence {
  index: number;
  name: string;
  args: Record<string, unknown>;
  recorded: { ok: boolean; result_sha256: string };
  replayed: { ok: boolean; result_sha256: string; result: string };
}

/** A renderer page stand-in: says hello with WebGL and answers every render request. */
async function stubRenderer(hubUrl: string) {
  const ws = new WebSocket(hubUrl.replace(/^http/, "ws") + "ws");
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  const state = { fail: false };
  ws.on("message", (raw, isBinary) => {
    if (isBinary) return;
    let msg: any;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type !== "render") return;
    const reply = state.fail ? { type: "render_result", id: msg.id, error: "render failed (as in the recorded run)" } : { type: "render_result", id: msg.id, png: BLANK_PNG };
    ws.send(JSON.stringify(reply));
  });
  ws.send(JSON.stringify({ type: "hello", role: "renderer", webgl: true }));
  return { state, close: () => ws.terminate() };
}

/** The call to make in place of a recorded one (only open_viewer is swapped). */
export function replayable(name: string, args: Record<string, unknown>): [string, Record<string, unknown>] {
  return name === "open_viewer" ? ["list_tasks", {}] : [name, args];
}

export async function replayCalls(calls: Pick<CallRecord, "name" | "args" | "ok">[], opts: { appendCheck?: boolean } = {}): Promise<ReplayResult> {
  const t0 = performance.now();
  const outDir = mkdtempSync(join(tmpdir(), "benchtop-replay-"));
  const bt = createBenchtop({ port: 0, open: false, outDir });
  let stub: Awaited<ReturnType<typeof stubRenderer>> | null = null;
  let client: Client | null = null;
  try {
    await bt.ready;
    stub = await stubRenderer(bt.hub.url);
    if (!(await bt.hub.waitForClient("renderer", 10000))) throw new Error("stub renderer did not register with the viewer hub");
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await bt.server.connect(serverSide);
    const recorder = new CallRecorder();
    client = new Client({ name: "benchtop-replay", version: VERSION });
    await client.connect(tapTransport(clientSide, recorder.sink));

    const invoke = async (name: string, args: Record<string, unknown>) => {
      const before = recorder.calls.length;
      try {
        await client!.callTool({ name, arguments: args }, undefined, { timeout: 10 * 60 * 1000 });
      } catch {
        // JSON-RPC errors are already captured from the raw response by the recorder
      }
      if (recorder.calls.length === before) {
        recorder.calls.push({ name, args, ok: false, result_sha256: "no-response", body: null, ms: 0 });
      }
      return recorder.calls[recorder.calls.length - 1];
    };

    for (const c of calls) {
      stub.state.fail = c.name === "get_camera_view" && c.ok === false;
      await invoke(...replayable(c.name, c.args ?? {}));
    }
    stub.state.fail = false;
    const replayed = recorder.calls.slice(0, calls.length);
    let check: any = null;
    let checkError: string | null = null;
    if (opts.appendCheck !== false) {
      const last = await invoke("check_task", {});
      if (last.ok) check = last.body;
      else checkError = canonical(last.body);
    }
    return {
      calls: replayed,
      check,
      check_error: checkError,
      wall_s: (performance.now() - t0) / 1000,
      benchtop_version: VERSION,
      node_version: process.version,
      mujoco_version: mujocoVersion(),
    };
  } finally {
    await client?.close().catch(() => {});
    stub?.close();
    await bt.shutdown().catch(() => {});
    rmSync(outDir, { recursive: true, force: true });
  }
}

/**
 * The first call whose replayed result differs from the recording. A
 * get_camera_view that failed live is compared by outcome only: its error text
 * names the missing browser, which a replay does not reproduce. open_viewer is
 * not compared (see replayable).
 */
export function firstDivergence(recorded: CallRecord[], replayed: RecordedCall[]): Divergence | null {
  for (let i = 0; i < recorded.length; i++) {
    const r = recorded[i];
    const p = replayed[i];
    if (!p) return { index: i, name: r.name, args: r.args, recorded: { ok: r.ok, result_sha256: r.result_sha256 }, replayed: { ok: false, result_sha256: "missing", result: "" } };
    if (r.name === "open_viewer") continue;
    const outcomeOnly = r.name === "get_camera_view" && !r.ok;
    if (p.ok !== r.ok || (!outcomeOnly && p.result_sha256 !== r.result_sha256)) {
      return { index: i, name: r.name, args: r.args, recorded: { ok: r.ok, result_sha256: r.result_sha256 }, replayed: { ok: p.ok, result_sha256: p.result_sha256, result: canonical(p.body).slice(0, 400) } };
    }
  }
  return null;
}
