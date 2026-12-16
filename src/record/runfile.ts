// The benchtop-run/1 file: what an agent called, in order, and a hash of what
// each call returned. Results are stored only as hashes of normalised text, so
// a run file carries no images, file paths or machine details, and replaying
// its calls in a fresh server can prove the episode happened as recorded.
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export const RUN_FORMAT = "benchtop-run/1";

export type Observe = "state" | "camera";

export interface CallRecord {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  result_sha256: string;
}

export interface RunFile {
  format: typeof RUN_FORMAT;
  benchtop_version: string | null;
  /** git commit of the benchtop checkout that served the run, when known */
  benchtop_commit?: string | null;
  node_version: string;
  mujoco_version: string | null;
  /** the episode that was requested (or, without a request, the first start_task's arguments) */
  task: string | null;
  seed: number | null;
  observe: Observe;
  agent: string;
  /** ISO time the recording started (null when unknown, e.g. a run rebuilt from a transcript) */
  started_at: string | null;
  calls: CallRecord[];
  /** the last check_task result the agent itself saw, as the live server returned it */
  final: { check: unknown | null };
}

/**
 * Keys whose values depend on the machine, the renderer or the wall clock
 * rather than on the simulation: camera file paths, which page rendered an
 * image, the viewer URL and how many tabs watch it.
 */
const VOLATILE = new Set(["saved_to", "rendered_by", "viewer", "url", "opened_with", "viewers_connected", "tabs_connected", "wall", "wall_s", "wall_ms", "elapsed_ms", "timestamp"]);

function scrub(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) if (!VOLATILE.has(k)) out[k] = scrub((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

/** JSON with sorted keys, so key order never changes a hash. */
export function canonical(v: unknown): string {
  return JSON.stringify(scrub(v));
}

function normText(text: string): unknown {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return scrub(parsed);
  } catch {
    // not JSON: keep the text as is
  }
  return text;
}

/**
 * Normalise a JSON-RPC response to tools/call. Text items are parsed as JSON
 * where possible and scrubbed of volatile keys; image items are dropped (their
 * pixels come from a browser and are not part of the simulation state).
 */
export function normaliseResponse(resp: { result?: any; error?: any }): { ok: boolean; text: string; body: unknown } {
  if (resp.error) {
    const body = { rpc_error: { code: resp.error.code ?? null, message: String(resp.error.message ?? "") } };
    return { ok: false, text: canonical(body), body };
  }
  const content: any[] = Array.isArray(resp.result?.content) ? resp.result.content : [];
  const texts = content.filter((c) => c?.type === "text").map((c) => normText(String(c.text ?? "")));
  return { ok: resp.result?.isError !== true, text: canonical(texts), body: texts.length === 1 ? texts[0] : texts };
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function readRun(path: string): RunFile {
  const run = JSON.parse(readFileSync(path, "utf8")) as RunFile;
  if (run.format !== RUN_FORMAT) throw new Error(`${path}: not a ${RUN_FORMAT} file (format=${JSON.stringify(run.format)})`);
  if (!Array.isArray(run.calls)) throw new Error(`${path}: no calls array`);
  return run;
}

/** Write atomically (temp file + rename), so a reader never sees half a file. */
export function writeRun(path: string, run: RunFile): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(run, null, 1) + "\n");
  renameSync(tmp, path);
}

/** Version of the @mujoco/mujoco package this install resolves, or null. */
export function mujocoVersion(): string | null {
  try {
    const require = createRequire(import.meta.url);
    let dir = dirname(require.resolve("@mujoco/mujoco"));
    for (let i = 0; i < 4; i++, dir = dirname(dir)) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
        if (pkg.name === "@mujoco/mujoco") return String(pkg.version);
      } catch {
        // keep walking up
      }
    }
  } catch {
    // not installed next to this module
  }
  return null;
}
