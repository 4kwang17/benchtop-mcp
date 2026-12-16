// The Claude Code adapter: one `claude -p` process per episode, with benchtop
// (behind the recording proxy) as its only tool server, the user's existing
// login, and as little of the user's own configuration as the CLI allows.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
export const PROMPT_VERSION = 1;
/** The fixed episode prompt. Only the start_task arguments vary. */
export function episodePrompt(task, seed, observe) {
    const args = observe === "state" ? { task_id: task, seed } : { task_id: task, seed, observe };
    return [
        "You are being evaluated on a simulated robot-arm task. Use only the benchtop MCP tools.",
        "",
        `1. Call start_task once with exactly these arguments: ${JSON.stringify(args)}.`,
        "2. Complete the task using the arm, gripper and observation tools.",
        "3. Do not call reset_scene, spawn_object, remove_object or start_task again: any of them voids the episode.",
        "4. When you think the task is done, call check_task, then stop and reply with a one-line summary.",
        "",
        "Your score is the state of the scene after your last tool call. There is no user to answer questions; work on your own until you finish.",
    ].join("\n");
}
export const promptSha = (p) => createHash("sha256").update(p).digest("hex");
/**
 * Environment for the child CLI. An API key or auth token would switch the CLI
 * from the subscription login to per-token billing, and variables inherited
 * from a surrounding Claude Code session (effort, plugin dirs, messaging
 * sockets) would leak that session's setup into the episode. Names only are
 * reported, never values.
 */
export function childEnv(base = process.env) {
    const drop = (k) => k === "ANTHROPIC_API_KEY" ||
        k === "ANTHROPIC_AUTH_TOKEN" ||
        k === "CLAUDECODE" ||
        k === "CLAUDE_PID" ||
        k === "CLAUDE_EFFORT" ||
        /^CLAUDE_CODE_(CHILD_|ENTRYPOINT|EXECPATH|MESSAGING_|PLUGIN_DIRS|SEND_FEEDBACK|SESSION_|STARTER_|SAFE_MODE|SIMPLE|SSE_PORT)/.test(k);
    const env = {};
    const dropped = [];
    for (const [k, v] of Object.entries(base)) {
        if (v === undefined)
            continue;
        if (drop(k))
            dropped.push(k);
        else
            env[k] = v;
    }
    return { env, dropped: dropped.sort() };
}
export function claudeVersion(bin = "claude") {
    const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 30000, env: childEnv().env });
    return r.status === 0 ? r.stdout.trim() : null;
}
/** CLAUDE.md / AGENTS.md files the CLI could pick up for an episode run in `cwd`. */
export function contextFiles(cwd) {
    const found = [];
    const names = ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"];
    for (let d = cwd;; d = dirname(d)) {
        for (const n of names)
            if (existsSync(join(d, n)))
                found.push(join(d, n));
        for (const n of names)
            if (existsSync(join(d, ".claude", n)))
                found.push(join(d, ".claude", n));
        if (dirname(d) === d)
            break;
    }
    const user = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "CLAUDE.md");
    if (existsSync(user))
        found.push(user);
    return found;
}
/** Fixed flags, minus the prompt, model, config path and budget. */
export function claudeArgs(prompt, mcpConfig, model, maxBudgetUsd) {
    const a = [
        "-p", prompt,
        "--strict-mcp-config", "--mcp-config", mcpConfig,
        "--tools", "",
        "--allowedTools", "mcp__benchtop__*",
        "--output-format", "stream-json", "--verbose",
        "--model", model,
        // measured with CLI 2.1.348: without these two, user plugins' SessionStart hooks
        // inject text into the episode; --safe-mode would also drop the --mcp-config server
        "--setting-sources", "local",
        "--disable-slash-commands",
        "--no-session-persistence",
    ];
    if (maxBudgetUsd !== null)
        a.push("--max-budget-usd", String(maxBudgetUsd));
    return a;
}
function summariseInit(e, hooks) {
    const tools = Array.isArray(e.tools) ? e.tools.map(String) : [];
    const servers = Array.isArray(e.mcp_servers) ? e.mcp_servers.map((s) => ({ name: String(s.name), status: String(s.status) })) : [];
    return {
        tools,
        only_benchtop_tools: tools.length > 0 && tools.every((t) => t.startsWith("mcp__benchtop__")),
        benchtop_connected: servers.some((s) => s.name === "benchtop" && s.status === "connected"),
        mcp_servers: servers,
        api_key_source: e.apiKeySource ?? null,
        claude_code_version: e.claude_code_version ?? null,
        model: e.model ?? null,
        plugins: Array.isArray(e.plugins) ? e.plugins.map((p) => String(p.name)) : [],
        skills: Array.isArray(e.skills) ? e.skills.length : 0,
        slash_commands: Array.isArray(e.slash_commands) ? e.slash_commands.length : 0,
        hooks_run: hooks,
    };
}
function summariseResult(e) {
    const u = e.usage ?? {};
    const num = (v) => (typeof v === "number" ? v : null);
    return {
        subtype: e.subtype ?? null,
        is_error: typeof e.is_error === "boolean" ? e.is_error : null,
        num_turns: num(e.num_turns),
        duration_ms: num(e.duration_ms),
        total_cost_usd: num(e.total_cost_usd),
        input_tokens: num(u.input_tokens),
        output_tokens: num(u.output_tokens),
        cache_read_input_tokens: num(u.cache_read_input_tokens),
        cache_creation_input_tokens: num(u.cache_creation_input_tokens),
    };
}
export async function runClaudeEpisode(o) {
    const t0 = performance.now();
    const child = spawn(o.bin, o.args, { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const transcript = o.transcript ? createWriteStream(o.transcript) : null;
    let init = null;
    let result = null;
    let hooks = 0;
    let uses = 0;
    let buf = "";
    let stderr = "";
    const onLine = (line) => {
        if (!line.trim())
            return;
        let e;
        try {
            e = JSON.parse(line);
        }
        catch {
            return;
        }
        if (e.type === "system" && e.subtype === "hook_started")
            hooks++;
        else if (e.type === "system" && e.subtype === "init")
            init = summariseInit(e, hooks);
        else if (e.type === "result")
            result = summariseResult(e);
        else if (e.type === "assistant" && Array.isArray(e.message?.content)) {
            for (const c of e.message.content)
                if (c?.type === "tool_use" && String(c.name).startsWith("mcp__benchtop__"))
                    uses++;
        }
    };
    child.stdout.on("data", (d) => {
        transcript?.write(d);
        buf += d.toString("utf8");
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
            onLine(buf.slice(0, i));
            buf = buf.slice(i + 1);
        }
    });
    child.stderr.on("data", (d) => {
        stderr = (stderr + d.toString("utf8")).slice(-4000);
    });
    let timedOut = false;
    const killGroup = (sig) => {
        try {
            process.kill(-child.pid, sig);
        }
        catch {
            // already gone
        }
    };
    const timer = setTimeout(() => {
        timedOut = true;
        killGroup("SIGTERM");
        setTimeout(() => killGroup("SIGKILL"), 8000).unref();
    }, o.timeoutS * 1000);
    const [code, signal] = await new Promise((resolve) => child.on("close", (c, s) => resolve([c, s])));
    clearTimeout(timer);
    onLine(buf);
    transcript?.end();
    // MCP servers the CLI started (the proxy and benchtop) share its process group:
    // give them time to write the run file and exit, then make sure they are gone
    const alive = () => {
        try {
            process.kill(-child.pid, 0);
            return true;
        }
        catch {
            return false;
        }
    };
    for (const [sig, ms] of [[null, 10000], ["SIGTERM", 5000], ["SIGKILL", 2000]]) {
        if (sig)
            killGroup(sig);
        const until = performance.now() + ms;
        while (alive() && performance.now() < until)
            await new Promise((r) => setTimeout(r, 100));
        if (!alive())
            break;
    }
    if (init)
        init.hooks_run = hooks;
    return { args: o.args, exit_code: code, signal, timed_out: timedOut, wall_s: (performance.now() - t0) / 1000, init, result, benchtop_tool_uses: uses, stderr_tail: stderr.slice(-800) };
}
