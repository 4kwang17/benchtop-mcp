#!/usr/bin/env node
var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
// benchtop-mcp: MCP server over stdio + local viewer on 127.0.0.1, plus
// subcommands (setup, eval, replay) loaded from ./commands/<name> on demand.
// Only node: builtins are imported up front, so `--version`, `--help` and the
// subcommands start without loading the MCP SDK or the physics engine.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
/** Subcommands this CLI knows; each is ./commands/<name>.js exporting main(argv): Promise<number>. */
const COMMANDS = {
    setup: "self-test, then print client configs with absolute paths",
    eval: "measure an MCP agent's success rate over tasks and seeds",
    replay: "re-simulate a recorded run file and verify its score",
};
// .ts when running from source (node src/cli.ts), .js from dist/
const EXT = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
const commandUrl = (name) => new URL(`./commands/${name}${EXT}`, import.meta.url);
function version() {
    try {
        return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "unknown";
    }
    catch {
        return "unknown";
    }
}
function help() {
    const cmds = Object.entries(COMMANDS)
        .filter(([name]) => existsSync(commandUrl(name)))
        .map(([name, what]) => `       benchtop-mcp ${name} [--help]  ${what}`)
        .join("\n");
    return `benchtop-mcp ${version()}
A robot-arm sandbox for AI agents: MuJoCo physics in an MCP server (stdio),
live Three.js viewer at http://127.0.0.1:<port>/.

Usage: benchtop-mcp [--open[=start]] [--port 7420] [--out DIR]
${cmds}

  --open        open the viewer in your browser (Chrome preferred) at the first
                tool call, so sessions that never use benchtop open no tab
  --open=start  open it as soon as the server starts (the 0.1.0 behaviour of --open)
  --no-open     never open it (overrides BENCHTOP_OPEN)
  --port N      first port to try for the viewer (default 7420; next free one is used)
  --out DIR     where get_camera_view saves PNGs (default: <tmp>/benchtop-mcp)
  -h, --help    show this help
  -v, --version print the version

Environment: BENCHTOP_PORT, BENCHTOP_OPEN=1 (same as --open; =start as --open=start),
BENCHTOP_OUT, BENCHTOP_SPEED (realtime factor while a viewer is open, default 1),
BENCHTOP_BROWSER (Chrome/Chromium path for headless camera renders),
BENCHTOP_GL=gpu|swiftshader.`;
}
function openMode(v) {
    const s = (v ?? "").trim().toLowerCase();
    if (["", "0", "false", "no", "off"].includes(s))
        return "off";
    if (["1", "true", "yes", "on", "lazy"].includes(s))
        return "lazy";
    if (s === "start")
        return "start";
    return null;
}
function parse(argv) {
    const o = {
        port: Number(process.env.BENCHTOP_PORT ?? 7420),
        open: openMode(process.env.BENCHTOP_OPEN) ?? "off",
        outDir: process.env.BENCHTOP_OUT,
    };
    const bad = (a) => {
        process.stderr.write(`unknown argument: ${a}\n\n${help()}\n`);
        process.exit(2);
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "-h" || a === "--help") {
            process.stderr.write(help() + "\n");
            process.exit(0);
        }
        else if (a === "-v" || a === "--version") {
            process.stderr.write(version() + "\n");
            process.exit(0);
        }
        else if (a === "--open")
            o.open = "lazy";
        else if (a.startsWith("--open="))
            o.open = openMode(a.slice(7)) ?? bad(a);
        else if (a === "--no-open")
            o.open = "off";
        else if (a === "--port")
            o.port = Number(argv[++i]);
        else if (a.startsWith("--port="))
            o.port = Number(a.slice(7));
        else if (a === "--out")
            o.outDir = argv[++i];
        else if (a.startsWith("--out="))
            o.outDir = a.slice(6);
        else
            bad(a);
    }
    if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535)
        o.port = 7420;
    return o;
}
async function runCommand(name, argv) {
    const url = commandUrl(name);
    if (!existsSync(url)) {
        process.stderr.write(`benchtop-mcp: this build has no ${name} command (${fileURLToPath(url)} is missing). See benchtop-mcp --help.\n`);
        return 1;
    }
    const mod = await import(__rewriteRelativeImportExtension(url.href));
    if (typeof mod.main !== "function") {
        process.stderr.write(`benchtop-mcp: ${fileURLToPath(url)} does not export main(argv)\n`);
        return 1;
    }
    const code = await mod.main(argv);
    return typeof code === "number" ? code : 0;
}
async function serve(argv) {
    const opts = parse(argv);
    // stdout belongs to the MCP protocol; anything else goes to stderr.
    console.log = (...a) => console.error(...a);
    const [{ StdioServerTransport }, { createBenchtop }, { registerPrompts }, { openInBrowser }] = await Promise.all([
        import("@modelcontextprotocol/sdk/server/stdio.js"),
        import("./server.js"),
        import("./prompts.js"),
        import("./viewer/headless.js"),
    ]);
    const app = createBenchtop({ port: opts.port, open: opts.open === "start", outDir: opts.outDir });
    registerPrompts(app.server);
    if (opts.open === "lazy") {
        app.hub.onFirstToolCall((tool) => {
            if (tool === "open_viewer")
                return; // that tool opens the viewer itself
            app.ready
                .then(async () => {
                if (app.hub.viewerCount() > 0)
                    return; // a tab is already watching
                const how = await openInBrowser(app.hub.url);
                process.stderr.write(`[benchtop] first tool call (${tool}): opened the viewer with ${how}\n`);
            })
                .catch((e) => process.stderr.write(`[benchtop] ${e?.message ?? e}\n`));
        });
    }
    const transport = new StdioServerTransport();
    // Protocol.connect chains a handler that was set before it, so this sees
    // every incoming message first. It only notes the first tools/call.
    transport.onmessage = (msg) => {
        const m = msg;
        if (m.method === "tools/call")
            app.hub.noteToolCall(String(m.params?.name ?? ""));
    };
    await app.server.connect(transport);
    let closing = false;
    async function exit(code = 0) {
        if (closing)
            return;
        closing = true;
        await Promise.race([app.shutdown(), new Promise((r) => setTimeout(r, 3000))]);
        process.exit(code);
    }
    process.stdin.on("close", () => exit(0));
    process.on("SIGINT", () => exit(0));
    process.on("SIGTERM", () => exit(0));
}
const argv = process.argv.slice(2);
if (argv[0] !== undefined && Object.hasOwn(COMMANDS, argv[0])) {
    let code = 1;
    try {
        code = await runCommand(argv[0], argv.slice(1));
    }
    catch (e) {
        process.stderr.write(`benchtop-mcp ${argv[0]}: ${e?.stack ?? e}\n`);
    }
    // a command may leave child processes or sockets behind: flush stdout, then exit
    process.stdout.write("", () => process.exit(code));
}
else {
    await serve(argv);
}
