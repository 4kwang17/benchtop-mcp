// Local HTTP + WebSocket server (127.0.0.1 only). Serves the Three.js viewer,
// streams simulation frames to every connected tab, relays the MCP call log,
// and asks a connected page to render camera images.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, sep } from "node:path";
import { WebSocketServer } from "ws";
import { PACKAGE_ROOT } from "../sim/robot.js";
const require = createRequire(import.meta.url);
const THREE_ROOT = dirname(dirname(require.resolve("three")));
const VIEWER_DIR = join(PACKAGE_ROOT, "viewer");
const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
};
export class ViewerHub {
    url = "";
    server = null;
    wss = null;
    clients = new Set();
    logs = [];
    pending = new Map();
    nextId = 1;
    meshCache = null;
    lastFrame = null;
    meta = {};
    world = null;
    /** resolve(true) when a WebGL-capable page with the role says hello; resolve(false) when one says it has no WebGL */
    waiters = [];
    toolCallSeen = false;
    firstCallHooks = [];
    /**
     * Run `fn` once, with the tool's name, when the first MCP tool call reaches
     * this hub (noteToolCall, or the first log entry). Registering after that
     * call has happened does nothing. Used by `--open` to open the viewer only in
     * sessions that actually use benchtop.
     */
    onFirstToolCall(fn) {
        if (!this.toolCallSeen)
            this.firstCallHooks.push(fn);
    }
    /** Tell the hub a tools/call request arrived (before it runs). Only the first call matters. */
    noteToolCall(tool) {
        if (this.toolCallSeen)
            return;
        this.toolCallSeen = true;
        for (const fn of this.firstCallHooks.splice(0)) {
            try {
                fn(tool);
            }
            catch (e) {
                process.stderr.write(`[benchtop] first-call hook failed: ${e?.message ?? e}\n`);
            }
        }
    }
    attach(world) {
        this.world = world;
        this.broadcastScene();
    }
    async start(port) {
        const server = createServer((req, res) => {
            this.handle(req, res).catch((e) => {
                res.writeHead(500, { "content-type": "text/plain" });
                res.end(String(e?.message ?? e));
            });
        });
        const tryListen = (p) => new Promise((resolve, reject) => {
            const onErr = (e) => {
                server.off("listening", onOk);
                reject(e);
            };
            const onOk = () => {
                server.off("error", onErr);
                resolve(server.address().port);
            };
            server.once("error", onErr);
            server.once("listening", onOk);
            server.listen(p, "127.0.0.1");
        });
        let bound = 0;
        for (let i = 0; i < 20 && !bound; i++) {
            try {
                bound = await tryListen(port === 0 ? 0 : port + i);
            }
            catch (e) {
                if (e.code !== "EADDRINUSE")
                    throw e;
            }
        }
        if (!bound)
            bound = await tryListen(0);
        this.server = server;
        this.url = `http://127.0.0.1:${bound}/`;
        this.wss = new WebSocketServer({ server, path: "/ws", maxPayload: 32 * 1024 * 1024 });
        this.wss.on("connection", (ws, req) => this.onConnection(ws, req));
        return this.url;
    }
    async stop() {
        for (const c of this.clients)
            c.ws.terminate();
        this.wss?.close();
        await new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
    }
    viewerCount() {
        return [...this.clients].filter((c) => c.role === "viewer").length;
    }
    // ----------------------------------------------------------------- http --
    async handle(req, res) {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const path = decodeURIComponent(url.pathname);
        if (path === "/meshes.bin") {
            if (!this.world)
                return this.send(res, 503, "text/plain", "starting");
            this.meshCache ??= this.world.meshBlob();
            return this.send(res, 200, "application/octet-stream", this.meshCache);
        }
        if (path === "/scene.json") {
            if (!this.world)
                return this.send(res, 503, "text/plain", "starting");
            return this.send(res, 200, MIME[".json"], JSON.stringify(this.world.describeScene()));
        }
        let file = null;
        if (path === "/" || path === "/index.html")
            file = join(VIEWER_DIR, "index.html");
        else if (path.startsWith("/app/"))
            file = safeJoin(VIEWER_DIR, path.slice(5));
        else if (path.startsWith("/vendor/three/"))
            file = safeJoin(THREE_ROOT, path.slice(14));
        if (!file)
            return this.send(res, 404, "text/plain", "not found");
        try {
            const body = await readFile(file);
            return this.send(res, 200, MIME[extname(file)] ?? "application/octet-stream", body);
        }
        catch {
            return this.send(res, 404, "text/plain", "not found");
        }
    }
    send(res, code, type, body) {
        res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
        res.end(body);
    }
    // ------------------------------------------------------------ websocket --
    onConnection(ws, req) {
        // Only pages served by this hub may connect (blocks other local sites).
        const origin = req.headers.origin;
        const host = req.headers.host ?? "";
        if (origin && origin !== `http://${host}` && origin !== this.url.replace(/\/$/, "")) {
            ws.close(1008, "origin not allowed");
            return;
        }
        const client = { ws, role: "viewer", webgl: false, since: Date.now() };
        ws.on("message", (raw, isBinary) => {
            if (isBinary)
                return;
            let msg;
            try {
                msg = JSON.parse(raw.toString());
            }
            catch {
                return;
            }
            if (msg.type === "hello") {
                client.role = msg.role === "renderer" ? "renderer" : "viewer";
                client.webgl = !!msg.webgl;
                this.clients.add(client);
                if (this.world)
                    this.sendJson(ws, { type: "scene", scene: this.world.describeScene() });
                this.sendJson(ws, { type: "log_replay", entries: this.logs.slice(-200) });
                this.sendJson(ws, { type: "meta", ...this.meta });
                if (this.lastFrame)
                    ws.send(this.lastFrame);
                this.waiters = this.waiters.filter((w) => {
                    if (w.role !== "any" && w.role !== client.role)
                        return true;
                    if (client.webgl)
                        w.resolve(true);
                    else if (client.role === "renderer")
                        w.resolve(false);
                    else
                        return true;
                    return false;
                });
            }
            else if (msg.type === "render_result") {
                const p = this.pending.get(msg.id);
                if (!p)
                    return;
                this.pending.delete(msg.id);
                clearTimeout(p.timer);
                if (msg.error)
                    p.reject(new Error(msg.error));
                else
                    p.resolve(Buffer.from(String(msg.png).replace(/^data:image\/png;base64,/, ""), "base64"));
            }
        });
        ws.on("close", () => this.clients.delete(client));
        ws.on("error", () => this.clients.delete(client));
    }
    sendJson(ws, msg) {
        if (ws.readyState === ws.OPEN)
            ws.send(JSON.stringify(msg));
    }
    broadcast(msg) {
        const s = JSON.stringify(msg);
        for (const c of this.clients)
            if (c.ws.readyState === c.ws.OPEN)
                c.ws.send(s);
    }
    broadcastScene() {
        if (this.world)
            this.broadcast({ type: "scene", scene: this.world.describeScene() });
    }
    /** Binary frame (float32): [version, time, ngeom, tcp xyz, opening, ncam, xpos(3n), xmat(9n), campos(3c), cammat(9c)]. */
    broadcastFrame(f) {
        const n = f.xpos.length / 3;
        const c = f.campos.length / 3;
        const buf = new Float32Array(8 + 12 * n + 12 * c);
        buf.set([f.version, f.time, n, f.tcp[0], f.tcp[1], f.tcp[2], f.opening, c]);
        buf.set(f.xpos, 8);
        buf.set(f.xmat, 8 + 3 * n);
        buf.set(f.campos, 8 + 12 * n);
        buf.set(f.cammat, 8 + 12 * n + 3 * c);
        this.lastFrame = Buffer.from(buf.buffer);
        for (const c of this.clients)
            if (c.ws.readyState === c.ws.OPEN && c.role === "viewer")
                c.ws.send(this.lastFrame);
    }
    setMeta(meta) {
        this.meta = { ...this.meta, ...meta };
        this.broadcast({ type: "meta", ...this.meta });
    }
    log(entry) {
        this.noteToolCall(entry.tool);
        this.logs.push(entry);
        if (this.logs.length > 500)
            this.logs.shift();
        this.broadcast({ type: "log", entry });
    }
    waitForClient(role, timeoutMs) {
        const have = [...this.clients].some((c) => c.webgl && (role === "any" || c.role === role));
        if (have)
            return Promise.resolve(true);
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.waiters = this.waiters.filter((x) => x !== w);
                resolve(false);
            }, timeoutMs);
            const w = {
                role,
                resolve: (ok) => {
                    clearTimeout(timer);
                    resolve(ok);
                },
            };
            this.waiters.push(w);
        });
    }
    /** Pick a page that can render: newest visible viewer tab first, then the headless renderer. */
    renderTarget() {
        const ok = [...this.clients].filter((c) => c.webgl && c.ws.readyState === c.ws.OPEN);
        ok.sort((a, b) => (a.role === b.role ? b.since - a.since : a.role === "viewer" ? -1 : 1));
        return ok[0] ?? null;
    }
    hasRenderer() {
        return this.renderTarget() !== null;
    }
    /** Which kind of page render() would use: a visible viewer tab or the hidden headless page. */
    rendererRole() {
        return this.renderTarget()?.role ?? null;
    }
    render(req, timeoutMs = 20000) {
        const target = this.renderTarget();
        if (!target)
            return Promise.reject(new Error("no page connected that can render"));
        if (this.lastFrame)
            target.ws.send(this.lastFrame);
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error("render timed out"));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.sendJson(target.ws, { type: "render", id, ...req });
        });
    }
}
function safeJoin(root, rel) {
    const p = normalize(join(root, rel));
    return p.startsWith(root + sep) ? p : null;
}
