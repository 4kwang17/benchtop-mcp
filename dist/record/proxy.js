#!/usr/bin/env node
// A stdio MCP proxy that records an agent's tool calls to a benchtop-run/1 file.
//
//   node dist/record/proxy.js --out run.json [--task stack --seed 3 --observe state --agent NAME] -- node dist/cli.js --port 0
//
// The MCP client launches the proxy instead of the server. The proxy starts the
// server command after "--", passes every JSON-RPC message through unchanged,
// and rewrites the run file (atomically) after each completed tool call, so the
// file is complete even if the client kills the proxy.
import { resolve } from "node:path";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallRecorder, tapTransport } from "./tap.js";
import { isEntry } from "./entry.js";
import { RUN_FORMAT, mujocoVersion, writeRun } from "./runfile.js";
const HELP = `Usage: proxy --out RUN.json [--task ID] [--seed N] [--observe state|camera] [--agent NAME] [--commit SHA] -- SERVER_CMD [ARGS...]

Records every tools/call that passes through to a benchtop-run/1 file. --task,
--seed and --observe state the episode the caller asked for; without them the
first start_task call's arguments are written.`;
function parse(argv) {
    const sep = argv.indexOf("--");
    if (sep < 0 || sep === argv.length - 1)
        return "missing '-- SERVER_CMD'";
    const o = { out: "", task: null, seed: null, observe: null, agent: "unknown", commit: null, command: argv[sep + 1], args: argv.slice(sep + 2) };
    const own = argv.slice(0, sep);
    for (let i = 0; i < own.length; i++) {
        const a = own[i];
        const val = () => {
            const v = own[++i];
            if (v === undefined)
                throw new Error(`${a} needs a value`);
            return v;
        };
        try {
            if (a === "--out")
                o.out = resolve(val());
            else if (a === "--task")
                o.task = val();
            else if (a === "--seed")
                o.seed = Number(val());
            else if (a === "--observe") {
                const v = val();
                if (v !== "state" && v !== "camera")
                    return `--observe must be state or camera, got ${v}`;
                o.observe = v;
            }
            else if (a === "--agent")
                o.agent = val();
            else if (a === "--commit")
                o.commit = val();
            else if (a === "-h" || a === "--help")
                return "help";
            else
                return `unknown argument: ${a}`;
        }
        catch (e) {
            return e.message;
        }
    }
    if (!o.out)
        return "--out is required";
    if (o.seed !== null && !Number.isInteger(o.seed))
        return "--seed must be an integer";
    return o;
}
export async function main(argv) {
    const opts = parse(argv);
    if (typeof opts === "string") {
        process.stderr.write(opts === "help" ? HELP + "\n" : `proxy: ${opts}\n\n${HELP}\n`);
        return opts === "help" ? 0 : 2;
    }
    const started = new Date().toISOString();
    const recorder = new CallRecorder();
    const mujoco = mujocoVersion();
    const snapshot = () => {
        const first = recorder.calls.find((c) => c.name === "start_task");
        const fa = (first?.args ?? {});
        return {
            format: RUN_FORMAT,
            benchtop_version: recorder.serverInfo?.version ?? null,
            benchtop_commit: opts.commit,
            node_version: process.version,
            mujoco_version: mujoco,
            task: opts.task ?? (typeof fa.task_id === "string" ? fa.task_id : null),
            seed: opts.seed ?? (first ? (typeof fa.seed === "number" ? fa.seed : 0) : null),
            observe: opts.observe ?? (fa.observe === "camera" ? "camera" : "state"),
            agent: opts.agent,
            started_at: started,
            calls: recorder.records(),
            final: { check: recorder.lastCheck() },
        };
    };
    const flush = () => {
        try {
            writeRun(opts.out, snapshot());
        }
        catch (e) {
            process.stderr.write(`[benchtop-proxy] could not write ${opts.out}: ${e.message}\n`);
        }
    };
    recorder.onCall = flush;
    flush();
    const child = tapTransport(new StdioClientTransport({ command: opts.command, args: opts.args, env: { ...process.env }, stderr: "inherit" }), recorder.sink);
    const upstream = new StdioServerTransport();
    let closing = false;
    const shutdown = async (code) => {
        if (closing)
            return;
        closing = true;
        flush();
        await Promise.race([child.close().catch(() => { }), new Promise((r) => setTimeout(r, 5000))]);
        flush();
        process.exit(code);
    };
    child.onmessage = (m) => {
        upstream.send(m).catch((e) => process.stderr.write(`[benchtop-proxy] to client: ${e.message}\n`));
    };
    child.onerror = (e) => process.stderr.write(`[benchtop-proxy] server: ${e.message}\n`);
    child.onclose = () => void shutdown(closing ? 0 : 1);
    upstream.onmessage = (m) => {
        if (closing)
            return;
        child.send(m).catch((e) => process.stderr.write(`[benchtop-proxy] to server: ${e.message}\n`));
    };
    upstream.onerror = (e) => process.stderr.write(`[benchtop-proxy] client: ${e.message}\n`);
    await child.start();
    await upstream.start();
    process.stdin.on("end", () => void shutdown(0));
    process.stdin.on("close", () => void shutdown(0));
    process.on("SIGINT", () => void shutdown(0));
    process.on("SIGTERM", () => void shutdown(0));
    return new Promise(() => { }); // runs until stdin closes
}
if (isEntry(import.meta.url)) {
    main(process.argv.slice(2)).then((code) => process.exit(code));
}
