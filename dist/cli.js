#!/usr/bin/env node
// benchtop-mcp: MCP server over stdio + local viewer on 127.0.0.1.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createBenchtop, VERSION } from "./server.js";
// stdout belongs to the MCP protocol; anything else goes to stderr.
console.log = (...a) => console.error(...a);
const HELP = `benchtop-mcp ${VERSION}
A robot-arm sandbox for AI agents: MuJoCo physics in an MCP server (stdio),
live Three.js viewer at http://127.0.0.1:<port>/.

Usage: benchtop-mcp [--open] [--port 7420] [--out DIR]

  --open        open the viewer in your browser (Chrome preferred) at startup
  --port N      first port to try for the viewer (default 7420; next free one is used)
  --out DIR     where get_camera_view saves PNGs (default: <tmp>/benchtop-mcp)
  -h, --help    show this help
  -v, --version print the version

Environment: BENCHTOP_PORT, BENCHTOP_OPEN=1, BENCHTOP_OUT, BENCHTOP_SPEED (realtime
factor while a viewer is open, default 1), BENCHTOP_BROWSER (Chrome/Chromium path for
headless camera renders), BENCHTOP_GL=gpu|swiftshader.`;
function parse(argv) {
    const o = {
        port: Number(process.env.BENCHTOP_PORT ?? 7420),
        open: process.env.BENCHTOP_OPEN === "1",
        outDir: process.env.BENCHTOP_OUT,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "-h" || a === "--help") {
            process.stderr.write(HELP + "\n");
            process.exit(0);
        }
        else if (a === "-v" || a === "--version") {
            process.stderr.write(VERSION + "\n");
            process.exit(0);
        }
        else if (a === "--open")
            o.open = true;
        else if (a === "--port")
            o.port = Number(argv[++i]);
        else if (a.startsWith("--port="))
            o.port = Number(a.slice(7));
        else if (a === "--out")
            o.outDir = argv[++i];
        else if (a.startsWith("--out="))
            o.outDir = a.slice(6);
        else {
            process.stderr.write(`unknown argument: ${a}\n\n${HELP}\n`);
            process.exit(2);
        }
    }
    if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535)
        o.port = 7420;
    return o;
}
const opts = parse(process.argv.slice(2));
const app = createBenchtop(opts);
const transport = new StdioServerTransport();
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
