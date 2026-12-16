#!/usr/bin/env node
// benchtop-mcp eval: how often does an MCP agent solve each task over N seeds?
//
//   benchtop-mcp eval --agent claude --model claude-haiku-5-5 --tasks stack,pick_place --seeds 0-4
//   benchtop-mcp eval --agent scripted --seeds 0-7
//
// Each episode runs the agent against benchtop behind a recording proxy, in an
// empty temporary directory. The score comes from replaying the recorded calls
// in a fresh server (see ../record/replay.ts), never from what the agent saw.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { TASKS } from "../sim/tasks.js";
import { PACKAGE_ROOT } from "../sim/robot.js";
import { VERSION } from "../server.js";
import { RUN_FORMAT, mujocoVersion, readRun } from "../record/runfile.js";
import { isEntry } from "../record/entry.js";
import { scoreEpisode } from "../eval/score.js";
import { runScripted } from "../eval/policies.js";
import { PROMPT_VERSION, childEnv, claudeArgs, claudeVersion, contextFiles, episodePrompt, promptSha, runClaudeEpisode } from "../eval/claude.js";
import { renderScorecard } from "../eval/scorecard.js";
const HELP = `Usage: benchtop-mcp eval [options]

Runs an agent on benchtop tasks over several seeds and writes results.jsonl,
scorecard.md and one benchtop-run/1 file per episode. Scores come from
replaying each episode's recorded tool calls in a fresh server.

  --agent claude|scripted   claude: Claude Code (\`claude -p\`) with your existing login;
                            scripted: the built-in reference policies (default claude)
  --model ID                model for --agent claude (default claude-haiku-5-5)
  --tasks a,b               task ids (default: all: ${TASKS.map((t) => t.id).join(", ")})
  --seeds 0-4               seed range or list, e.g. 0-12 or 1,3,5 (default 0-4)
  --observe state|camera    observation mode passed to start_task (default state)
  --timeout S               per-episode time limit in seconds (default 900)
  --max-budget-usd X        per-episode cap passed to claude -p (default 1)
  --out DIR                 results directory (default ./benchtop-eval/<date>-<agent>-<observe>)
  --resume                  keep the episodes already in DIR/results.jsonl, run the
                            missing ones, and score them all together
  --transcripts DIR         also save each episode's raw stream-json output there
  --claude-bin PATH         Claude Code executable (default: claude on PATH)

This command calls no model API itself. --agent claude runs your installed
Claude Code CLI under its existing login, with ANTHROPIC_API_KEY and
ANTHROPIC_AUTH_TOKEN removed from its environment, so it cannot fall back to
per-token API billing. --agent scripted uses no model at all.`;
function parseSeeds(s) {
    const out = [];
    for (const part of s.split(",").map((p) => p.trim()).filter(Boolean)) {
        const m = /^(\d+)-(\d+)$/.exec(part);
        if (m)
            for (let i = Number(m[1]); i <= Number(m[2]); i++)
                out.push(i);
        else if (/^\d+$/.test(part))
            out.push(Number(part));
        else
            throw new Error(`bad seed list: ${s}`);
    }
    if (!out.length)
        throw new Error(`bad seed list: ${s}`);
    return [...new Set(out)];
}
function parse(argv) {
    const o = { agent: "claude", model: "claude-haiku-5-5", tasks: TASKS.map((t) => t.id), seeds: [0, 1, 2, 3, 4], observe: "state", timeoutS: 900, budget: 1, out: null, resume: false, transcripts: null, claudeBin: process.env.BENCHTOP_CLAUDE ?? "claude" };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const [flag, inline] = a.startsWith("--") && a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, undefined];
        const val = () => {
            const v = inline ?? argv[++i];
            if (v === undefined)
                throw new Error(`${flag} needs a value`);
            return v;
        };
        try {
            if (flag === "-h" || flag === "--help")
                return "help";
            else if (flag === "--agent") {
                const v = val();
                if (v !== "claude" && v !== "scripted")
                    return `--agent must be claude or scripted (the Codex adapter is not in this build)`;
                o.agent = v;
            }
            else if (flag === "--model")
                o.model = val();
            else if (flag === "--tasks") {
                o.tasks = val().split(",").map((t) => t.trim()).filter(Boolean);
                const bad = o.tasks.filter((t) => !TASKS.some((d) => d.id === t));
                if (bad.length || !o.tasks.length)
                    return `unknown task(s): ${bad.join(", ")}; available: ${TASKS.map((t) => t.id).join(", ")}`;
            }
            else if (flag === "--seeds")
                o.seeds = parseSeeds(val());
            else if (flag === "--observe") {
                const v = val();
                if (v !== "state" && v !== "camera")
                    return "--observe must be state or camera";
                o.observe = v;
            }
            else if (flag === "--timeout")
                o.timeoutS = Number(val());
            else if (flag === "--max-budget-usd") {
                const v = val();
                o.budget = v === "none" ? null : Number(v);
            }
            else if (flag === "--out")
                o.out = resolve(val());
            else if (flag === "--resume")
                o.resume = true;
            else if (flag === "--transcripts")
                o.transcripts = resolve(val());
            else if (flag === "--claude-bin")
                o.claudeBin = val();
            else
                return `unknown argument: ${a}`;
        }
        catch (e) {
            return e.message;
        }
    }
    if (o.agent === "scripted" && o.observe === "camera")
        return "the scripted policies read object poses, so they need --observe state (examples/solve-stack-vision.mjs is a pixels-only stack reference)";
    if (!(o.timeoutS > 0))
        return "--timeout must be a positive number of seconds";
    if (o.budget !== null && !(o.budget > 0))
        return "--max-budget-usd must be positive (or none)";
    return o;
}
const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
const here = (rel) => fileURLToPath(new URL(`${rel}.${ext}`, import.meta.url));
const PROXY = here("../record/proxy");
const SERVER = here("../cli");
const REPLAY = here("./replay");
function gitCommit() {
    const r = spawnSync("git", ["-C", PACKAGE_ROOT, "rev-parse", "--short", "HEAD"], { encoding: "utf8" });
    if (r.status !== 0)
        return null;
    const dirty = spawnSync("git", ["-C", PACKAGE_ROOT, "status", "--porcelain", "--", "src", "dist"], { encoding: "utf8" });
    return r.stdout.trim() + (dirty.stdout.trim() ? "-dirty" : "");
}
/**
 * Server environment for episodes: no viewer at startup, and on Linux no display,
 * so an agent's open_viewer call cannot open a window on the desktop (headless
 * camera renders do not need one).
 */
const HEADLESS_ENV = { BENCHTOP_OPEN: "0", DISPLAY: "", WAYLAND_DISPLAY: "" };
const localDate = () => new Date().toLocaleDateString("sv-SE");
function emptyRun(o, req, agent) {
    return { format: RUN_FORMAT, benchtop_version: null, node_version: process.version, mujoco_version: null, task: req.task, seed: req.seed, observe: req.observe, agent, started_at: null, calls: [], final: { check: null } };
}
function serverCommand(runPath, req, agent, commit, views) {
    return [PROXY, "--out", runPath, "--task", req.task, "--seed", String(req.seed), "--observe", req.observe, "--agent", agent, ...(commit ? ["--commit", commit] : []), "--", process.execPath, SERVER, "--port", "0", "--out", views];
}
async function scriptedEpisode(cmd, cwd, req) {
    const t0 = performance.now();
    const env = { ...process.env, ...HEADLESS_ENV };
    const transport = new StdioClientTransport({ command: process.execPath, args: cmd, cwd, env, stderr: "ignore" });
    const client = new Client({ name: "benchtop-eval-scripted", version: VERSION });
    let error = null;
    try {
        await client.connect(transport);
        const call = async (name, args = {}) => {
            const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 10 * 60 * 1000 });
            const text = res.content?.find((c) => c.type === "text")?.text ?? "{}";
            let body;
            try {
                body = JSON.parse(text);
            }
            catch {
                body = { message: text };
            }
            if (res.isError)
                throw new Error(`${name}: ${body.error ?? "error"}: ${body.message ?? text}`);
            return body;
        };
        ({ error } = await runScripted(call, req.task, req.seed, req.observe));
    }
    catch (e) {
        error = e.message;
    }
    finally {
        await client.close().catch(() => { });
    }
    return { wall_s: (performance.now() - t0) / 1000, error };
}
function replayInChild(runPath) {
    const r = spawnSync(process.execPath, [REPLAY, runPath, "--json"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 15 * 60 * 1000 });
    const line = r.stdout.trim().split("\n").filter(Boolean).pop();
    if (r.status !== 0 || !line)
        throw new Error(`replay failed (exit ${r.status}): ${r.stderr.slice(-600)}`);
    return JSON.parse(line);
}
export async function main(argv) {
    const parsed = parse(argv);
    if (typeof parsed === "string") {
        if (parsed === "help") {
            console.log(HELP);
            return 0;
        }
        console.error(`eval: ${parsed}\n\n${HELP}`);
        return 2;
    }
    const o = parsed;
    const date = localDate();
    const out = o.out ?? resolve("benchtop-eval", `${date}-${o.agent === "claude" ? o.model.replace(/[^\w.-]+/g, "_") : "scripted"}-${o.observe}`);
    const runsDir = join(out, "runs");
    mkdirSync(runsDir, { recursive: true });
    if (o.transcripts)
        mkdirSync(o.transcripts, { recursive: true });
    const resultsPath = join(out, "results.jsonl");
    const commit = gitCommit();
    const mujoco = mujocoVersion();
    let cliVersion = null;
    const { env: claudeEnv, dropped } = childEnv();
    delete claudeEnv.BENCHTOP_OPEN;
    if (o.agent === "claude") {
        cliVersion = claudeVersion(o.claudeBin);
        if (!cliVersion) {
            console.error(`eval: could not run \`${o.claudeBin} --version\`. Install Claude Code and log in (\`claude\` once, interactively), or pass --claude-bin.`);
            return 2;
        }
        console.log(`preflight: ${cliVersion}; removed from its environment: ${dropped.length ? dropped.join(", ") : "nothing"}`);
    }
    const done = new Map();
    if (o.resume && existsSync(resultsPath)) {
        for (const l of readFileSync(resultsPath, "utf8").split("\n").filter(Boolean)) {
            const r = JSON.parse(l);
            done.set(`${r.task}:${r.seed}`, r);
        }
    }
    else
        writeFileSync(resultsPath, "");
    const episodes = o.tasks.flatMap((task) => o.seeds.map((seed) => ({ task, seed, observe: o.observe })));
    const agentLabel = o.agent === "claude" ? `claude-code/${(cliVersion ?? "").split(" ")[0]} model=${o.model}` : "scripted/policies.ts";
    const contexts = new Set();
    let n = 0;
    let checkedTools = false;
    for (const req of episodes) {
        n++;
        if (done.has(`${req.task}:${req.seed}`))
            continue;
        const tmp = mkdtempSync(join(tmpdir(), "benchtop-eval-"));
        const cwd = join(tmp, "cwd");
        mkdirSync(cwd);
        const views = join(tmp, "views");
        const runPath = join(runsDir, `${req.task}-s${req.seed}.json`);
        rmSync(runPath, { force: true });
        const cmd = serverCommand(runPath, req, agentLabel, commit, views);
        let wall = 0;
        let error = null;
        const harness = [];
        let ep = null;
        const prompt = episodePrompt(req.task, req.seed, req.observe);
        try {
            if (o.agent === "scripted") {
                ({ wall_s: wall, error } = await scriptedEpisode(cmd, cwd, req));
            }
            else {
                for (const f of contextFiles(cwd))
                    contexts.add(f);
                const cfg = join(tmp, "mcp.json");
                writeFileSync(cfg, JSON.stringify({ mcpServers: { benchtop: { command: process.execPath, args: cmd, env: HEADLESS_ENV } } }, null, 1));
                ep = await runClaudeEpisode({ bin: o.claudeBin, args: claudeArgs(prompt, cfg, o.model, o.budget), cwd, env: claudeEnv, timeoutS: o.timeoutS, transcript: o.transcripts ? join(o.transcripts, `${req.task}-s${req.seed}.jsonl`) : undefined });
                wall = ep.wall_s;
                if (ep.timed_out)
                    error = `timed out after ${o.timeoutS} s`;
                else if (ep.result?.is_error || (ep.result && ep.result.subtype !== "success"))
                    error = `claude ended with ${ep.result.subtype}`;
                else if (!ep.result)
                    error = `claude exited ${ep.exit_code ?? ep.signal} without a result: ${ep.stderr_tail.trim().split("\n").pop() ?? ""}`;
                if (error)
                    harness.push(error);
                if (!checkedTools && ep.init && !ep.init.only_benchtop_tools) {
                    console.error(`eval: the CLI offered tools other than benchtop's (${ep.init.tools.filter((t) => !t.startsWith("mcp__benchtop__")).join(", ")}); stopping, the numbers would not be comparable.`);
                    return 1;
                }
                checkedTools ||= !!ep.init;
                // drop the CLI's per-directory data for the temporary episode directory
                spawnSync(o.claudeBin, ["purge", cwd, "--yes"], { cwd: tmpdir(), env: claudeEnv, stdio: "ignore", timeout: 30000 });
            }
        }
        finally {
            rmSync(tmp, { recursive: true, force: true });
        }
        let run;
        try {
            run = readRun(runPath);
        }
        catch {
            run = emptyRun(o, req, agentLabel);
            error ??= "no run file was written";
            if (!harness.length)
                harness.push(error);
        }
        let rep;
        try {
            rep = run.calls.length ? replayInChild(runPath) : { check: null, check_error: "no calls", wall_s: 0, first_divergence: null };
        }
        catch (e) {
            rep = { check: null, check_error: e.message, wall_s: 0, first_divergence: null };
        }
        const s = scoreEpisode(run, req, rep, rep.first_divergence ?? null, harness);
        const line = {
            task: req.task,
            seed: req.seed,
            observe: req.observe,
            agent: agentLabel,
            model: o.agent === "claude" ? o.model : null,
            success: s.success,
            score: s.score,
            valid: s.valid,
            invalid_reasons: s.invalid_reasons,
            live_success: s.live_success,
            replay_matches: s.replay_matches,
            first_divergence: s.first_divergence ? { index: s.first_divergence.index, name: s.first_divergence.name } : null,
            check_observe: typeof s.check?.metrics?.observe === "string" ? s.check.metrics.observe : null,
            calls: s.calls,
            camera_views: s.camera_views,
            collisions: s.collisions,
            wall_s: +wall.toFixed(2),
            cost_usd: ep?.result?.total_cost_usd ?? null,
            timed_out: ep?.timed_out ?? false,
            error,
            run_file: relative(out, runPath),
            date,
            benchtop_version: run.benchtop_version ?? VERSION,
            benchtop_commit: commit,
            node_version: process.version,
            mujoco_version: mujoco,
            cli_version: cliVersion,
            prompt_version: o.agent === "claude" ? PROMPT_VERSION : null,
            prompt_sha256: o.agent === "claude" ? promptSha(prompt) : null,
            claude: ep
                ? {
                    only_benchtop_tools: ep.init?.only_benchtop_tools ?? null,
                    benchtop_connected: ep.init?.benchtop_connected ?? null,
                    api_key_source: ep.init?.api_key_source ?? null,
                    plugins: ep.init?.plugins ?? [],
                    skills: ep.init?.skills ?? 0,
                    slash_commands: ep.init?.slash_commands ?? 0,
                    hooks_run: ep.init?.hooks_run ?? 0,
                    num_turns: ep.result?.num_turns ?? null,
                    result_subtype: ep.result?.subtype ?? null,
                    benchtop_tool_uses: ep.benchtop_tool_uses,
                }
                : null,
        };
        appendFileSync(resultsPath, JSON.stringify(line) + "\n");
        done.set(`${req.task}:${req.seed}`, line);
        const cost = line.cost_usd !== null ? `, $${line.cost_usd.toFixed(4)}` : "";
        console.log(`[${n}/${episodes.length}] ${req.task} s${req.seed}: ${line.success ? "success" : "failure"} (score ${line.score}, ${line.calls} calls, ${line.wall_s.toFixed(1)} s${cost})${line.valid ? "" : ` INVALID: ${line.invalid_reasons.join("; ")}`}${line.replay_matches ? "" : " [replay differs]"}${error ? ` [${error}]` : ""}`);
    }
    // the scorecard covers every episode in results.jsonl (with --resume, earlier runs' too)
    const order = (t) => TASKS.findIndex((d) => d.id === t);
    const lines = [...done.values()].sort((a, b) => order(a.task) - order(b.task) || a.seed - b.seed);
    const samplePrompt = o.agent === "claude" ? episodePrompt("<task>", 0, o.observe).replace('"seed":0', '"seed":<seed>') : null;
    const md = renderScorecard(lines, {
        title: `benchtop eval: ${o.agent === "claude" ? `Claude Code, ${o.model}` : "scripted reference policies"}, observe=${o.observe}`,
        invocation: o.agent === "claude" ? `claude ${claudeArgs("<prompt>", "<tmp>/mcp.json", o.model, o.budget).map((a) => (a === "" ? '""' : /[\s*]/.test(a) ? `'${a}'` : a)).join(" ")}` : null,
        prompt: samplePrompt,
        dropped_env: o.agent === "claude" ? dropped : [],
        context_files: [...contexts].map((f) => f.replace(homedir(), "~")),
        safe_mode_note: o.agent === "claude" ? "--safe-mode is not used: with CLI 2.1.348 it also dropped the --mcp-config server (init listed no tools)" : null,
    });
    writeFileSync(join(out, "scorecard.md"), md);
    const k = lines.filter((l) => l.success).length;
    console.log(`\n${k}/${lines.length} episodes succeeded. Wrote ${join(out, "results.jsonl")} and ${join(out, "scorecard.md")}`);
    return 0;
}
if (isEntry(import.meta.url)) {
    main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
        console.error(e?.stack ?? e);
        process.exit(2);
    });
}
