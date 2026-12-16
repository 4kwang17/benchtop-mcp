// scorecard.md from results.jsonl lines.
import { median, wilson } from "./score.ts";

export interface ResultLine {
  task: string;
  seed: number;
  observe: string;
  agent: string;
  model: string | null;
  success: boolean;
  score: number;
  valid: boolean;
  invalid_reasons: string[];
  live_success: boolean | null;
  replay_matches: boolean;
  first_divergence: { index: number; name: string } | null;
  /** metrics.observe of the replayed check_task (null when it failed or a pre-observe build served it) */
  check_observe?: string | null;
  calls: number;
  camera_views: number;
  collisions: number | null;
  wall_s: number;
  cost_usd: number | null;
  timed_out: boolean;
  error: string | null;
  run_file: string;
  date: string;
  benchtop_version: string | null;
  benchtop_commit: string | null;
  node_version: string;
  mujoco_version: string | null;
  cli_version: string | null;
  prompt_version: number | null;
  prompt_sha256: string | null;
  claude?: {
    only_benchtop_tools: boolean | null;
    benchtop_connected: boolean | null;
    api_key_source: string | null;
    plugins: string[];
    skills: number;
    slash_commands: number;
    hooks_run: number;
    num_turns: number | null;
    result_subtype: string | null;
    benchtop_tool_uses: number;
  } | null;
}

export interface ScorecardMeta {
  title: string;
  invocation: string | null;
  prompt: string | null;
  dropped_env: string[];
  context_files: string[];
  safe_mode_note: string | null;
}

const f2 = (v: number | null) => (v === null ? "-" : v.toFixed(2));
const f1 = (v: number | null) => (v === null ? "-" : v.toFixed(1));
const pct = (v: number) => `${Math.round(v * 100)}%`;

function seedsLabel(seeds: number[]): string {
  const s = [...new Set(seeds)].sort((a, b) => a - b);
  if (!s.length) return "-";
  const contiguous = s.every((v, i) => i === 0 || v === s[i - 1] + 1);
  return contiguous && s.length > 2 ? `${s[0]}-${s[s.length - 1]}` : s.join(", ");
}

function row(label: string, rs: ResultLine[]): string {
  const n = rs.length;
  const k = rs.filter((r) => r.success).length;
  const [lo, hi] = wilson(k, n);
  const mean = n ? rs.reduce((a, r) => a + r.score, 0) / n : null;
  const cams = n ? rs.reduce((a, r) => a + r.camera_views, 0) / n : null;
  const zeroCam = rs.filter((r) => r.camera_views === 0).length;
  const coll = rs.reduce((a, r) => a + (r.collisions ?? 0), 0);
  const invalid = rs.filter((r) => !r.valid).length;
  const match = rs.filter((r) => r.replay_matches).length;
  const costs = rs.map((r) => r.cost_usd).filter((c): c is number => typeof c === "number");
  const cost = costs.length ? `$${costs.reduce((a, c) => a + c, 0).toFixed(3)}` : "-";
  return `| ${label} | ${k}/${n} | ${n ? pct(k / n) : "-"} | ${pct(lo)}-${pct(hi)} | ${f2(mean)} | ${f1(median(rs.map((r) => r.calls)))} | ${f1(median(rs.map((r) => r.wall_s)))} | ${f2(cams)} (${zeroCam} with none) | ${coll} | ${invalid} | ${match}/${n} | ${cost} |`;
}

export function renderScorecard(lines: ResultLine[], meta: ScorecardMeta): string {
  const tasks = [...new Set(lines.map((l) => l.task))];
  const first = lines[0];
  const out: string[] = [];
  out.push(`# ${meta.title}`, "");
  const dates = [...new Set(lines.map((l) => l.date))].sort();
  const perTask = tasks.map((t) => seedsLabel(lines.filter((l) => l.task === t).map((l) => l.seed)));
  const seedText = perTask.every((s) => s === perTask[0]) ? `${tasks.length} task(s) x seeds ${perTask[0]}` : tasks.map((t, i) => `${t} seeds ${perTask[i]}`).join("; ");
  out.push(
    `${lines.length} episodes (${seedText}), observe=${first?.observe ?? "?"}, run ${dates.join(", ")}.`,
    "Every score is the check_task of a replay of the episode's recorded tool calls in a fresh server. The agent's own check_task results are not used. An invalid episode counts as a failure.",
    "",
  );
  out.push(
    "| task | success | rate | Wilson 95% CI | mean score | median calls | median wall s | camera views per episode | collisions (sum) | invalid | replay = recording | CLI list-price cost |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const t of tasks) out.push(row(t, lines.filter((l) => l.task === t)));
  if (tasks.length > 1) out.push(row("all", lines));
  out.push("");

  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.map((x) => x ?? "unknown"))].join(", ");
  out.push("## Setup", "");
  out.push(`- agent: ${uniq(lines.map((l) => l.agent))}`);
  if (lines.some((l) => l.cli_version)) out.push(`- CLI: ${uniq(lines.map((l) => l.cli_version))}`);
  out.push(`- benchtop ${uniq(lines.map((l) => l.benchtop_version))} at commit ${uniq(lines.map((l) => l.benchtop_commit))}; Node ${uniq(lines.map((l) => l.node_version))}; MuJoCo WASM ${uniq(lines.map((l) => l.mujoco_version))}`);
  if (meta.prompt) {
    out.push(`- prompt v${first?.prompt_version} (sha256 ${first?.prompt_sha256?.slice(0, 12)}), with this episode's task and seed:`, "", "```text", meta.prompt, "```", "");
  }
  if (meta.invocation) out.push(`- invocation: \`${meta.invocation}\``);
  if (meta.dropped_env.length) out.push(`- removed from the CLI's environment (names only): ${meta.dropped_env.join(", ")}`);
  const obsMatch = lines.filter((l) => l.check_observe === l.observe).length;
  out.push(`- replayed check_task reports metrics.observe equal to the requested mode: ${obsMatch}/${lines.length} episodes`);
  out.push("");

  const cl = lines.filter((l) => l.claude);
  if (cl.length) {
    out.push("## Preflight and confounds", "");
    const n = cl.length;
    out.push(`- init event listed only mcp__benchtop__* tools: ${cl.filter((l) => l.claude!.only_benchtop_tools).length}/${n} episodes`);
    out.push(`- benchtop server connected at init: ${cl.filter((l) => l.claude!.benchtop_connected).length}/${n}`);
    out.push(`- auth (init apiKeySource): ${uniq(cl.map((l) => l.claude!.api_key_source))} ("none" = the CLI's own subscription login, no API key)`);
    out.push(`- hooks run: ${cl.reduce((a, l) => a + l.claude!.hooks_run, 0)}; skills listed: ${Math.max(...cl.map((l) => l.claude!.skills))}; slash commands: ${Math.max(...cl.map((l) => l.claude!.slash_commands))}`);
    out.push(`- plugins still reported by the CLI: ${uniq(cl.flatMap((l) => l.claude!.plugins)) || "none"} (confound: they ship with the CLI and cannot be switched off from the command line)`);
    out.push(`- CLAUDE.md / AGENTS.md files visible from the episode directory: ${meta.context_files.length ? meta.context_files.join(", ") : "none"}`);
    if (meta.safe_mode_note) out.push(`- ${meta.safe_mode_note}`);
    out.push("");
  }

  out.push("## Episodes", "");
  out.push("| task | seed | success | score | valid | calls | camera views | collisions | wall s | live check said | notes |", "|---|---|---|---|---|---|---|---|---|---|---|");
  for (const l of lines) {
    const notes = [
      ...l.invalid_reasons,
      l.replay_matches ? "" : `replay differs from the recording at call #${(l.first_divergence?.index ?? -1) + 1} ${l.first_divergence?.name ?? ""}`,
      l.timed_out ? "timed out" : "",
      l.error && !l.invalid_reasons.includes(l.error) ? l.error : "",
    ].filter(Boolean);
    out.push(`| ${l.task} | ${l.seed} | ${l.success ? "yes" : "no"} | ${l.score} | ${l.valid ? "yes" : "no"} | ${l.calls} | ${l.camera_views} | ${l.collisions ?? "-"} | ${f1(l.wall_s)} | ${l.live_success === null ? "no check" : l.live_success ? "success" : "failure"} | ${notes.join("; ").replace(/\|/g, "/")} |`);
  }
  out.push("");
  return out.join("\n");
}
