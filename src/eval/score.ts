// Scoring an episode from its run file. The agent's own check_task results are
// never trusted: the run is validated against the episode that was requested,
// then its calls are replayed in a fresh server and the appended check_task is
// the score.
import type { CallRecord, Observe, RunFile } from "../record/runfile.ts";
import type { Divergence, ReplayResult } from "../record/replay.ts";

export interface EpisodeRequest {
  task: string;
  seed: number;
  observe: Observe;
}

/** Calls that change the scene behind the task's back. */
const SCENE_EDITS = new Set(["spawn_object", "remove_object", "reset_scene"]);

/**
 * Rules that need only the recorded calls:
 * - the episode starts at the first start_task the server accepted, which must
 *   ask for the requested task, seed and observe mode (a refused start_task
 *   before it changed nothing and is ignored);
 * - after it, any spawn_object, remove_object or reset_scene (refused or not), or
 *   another start_task, voids the episode.
 */
export function validateCalls(calls: CallRecord[], req: EpisodeRequest): string[] {
  const reasons: string[] = [];
  const i0 = calls.findIndex((c) => c.name === "start_task" && c.ok);
  if (i0 < 0) return [calls.some((c) => c.name === "start_task") ? "no start_task call succeeded" : "no start_task call"];
  const a = calls[i0].args ?? {};
  const seed = a.seed === undefined ? 0 : a.seed;
  const observe = a.observe === undefined ? "state" : a.observe;
  if (a.task_id !== req.task) reasons.push(`start_task asked for task ${JSON.stringify(a.task_id)}, the episode is ${req.task}`);
  if (seed !== req.seed) reasons.push(`start_task asked for seed ${JSON.stringify(seed)}, the episode is seed ${req.seed}`);
  if (observe !== req.observe) reasons.push(`start_task asked for observe ${JSON.stringify(observe)}, the episode is ${req.observe}`);
  calls.slice(i0 + 1).forEach((c, k) => {
    const n = i0 + k + 2;
    if (SCENE_EDITS.has(c.name)) reasons.push(`scene edit after start_task: ${c.name} (call #${n}${c.ok ? "" : ", refused"})`);
    else if (c.name === "start_task") reasons.push(`second start_task (call #${n}${c.ok ? "" : ", refused"})`);
  });
  return reasons;
}

/**
 * Rules on a check_task body. metrics.observe must match the requested mode; a
 * server that silently dropped the observe argument reports none, which reads
 * as "state", so a camera episode on such a server is void.
 */
export function validateCheck(check: any, req: EpisodeRequest, label: string): string[] {
  if (!check || typeof check !== "object") return [];
  const reasons: string[] = [];
  const observe = check.metrics?.observe ?? "state";
  if (observe !== req.observe) reasons.push(`${label} check_task reports observe ${JSON.stringify(observe)}, the episode is ${req.observe}`);
  if (check.task !== undefined && check.task !== req.task) reasons.push(`${label} check_task scores task ${check.task}, the episode is ${req.task}`);
  if (check.seed !== undefined && check.seed !== req.seed) reasons.push(`${label} check_task scores seed ${check.seed}, the episode is ${req.seed}`);
  return reasons;
}

export interface EpisodeScore {
  valid: boolean;
  invalid_reasons: string[];
  success: boolean;
  score: number;
  /** the authoritative check_task from the replay */
  check: any | null;
  /** what the agent's last check_task said live (informational) */
  live_success: boolean | null;
  replay_matches: boolean;
  first_divergence: Divergence | null;
  calls: number;
  camera_views: number;
  collisions: number | null;
  replay_wall_s: number;
}

/**
 * Score one episode. `harness` lists episode-level failures found outside the
 * run file (a timeout, the agent process ending in an error): each voids the
 * episode, because the agent did not finish within the rules.
 */
export function scoreEpisode(run: RunFile, req: EpisodeRequest, replay: Pick<ReplayResult, "check" | "check_error" | "wall_s">, divergence: Divergence | null, harness: string[] = []): EpisodeScore {
  const reasons = [...harness, ...validateCalls(run.calls, req)];
  const live = run.final?.check as any;
  reasons.push(...validateCheck(live, req, "live"));
  if (replay.check) reasons.push(...validateCheck(replay.check, req, "replayed"));
  else reasons.push(`replayed check_task failed: ${replay.check_error ?? "no result"}`);
  const valid = reasons.length === 0;
  const check = replay.check;
  return {
    valid,
    invalid_reasons: reasons,
    success: valid && check?.success === true,
    score: valid && typeof check?.score === "number" ? check.score : 0,
    check,
    live_success: live && typeof live === "object" ? live.success === true : null,
    replay_matches: divergence === null,
    first_divergence: divergence,
    calls: run.calls.length,
    camera_views: run.calls.filter((c) => c.name === "get_camera_view").length,
    collisions: typeof check?.metrics?.collisions === "number" ? check.metrics.collisions : null,
    replay_wall_s: replay.wall_s,
  };
}

/** Wilson score interval for k successes in n trials (95% by default). */
export function wilson(k: number, n: number, z = 1.959964): [number, number] {
  if (n === 0) return [0, 1];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

export function median(xs: number[]): number | null {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
