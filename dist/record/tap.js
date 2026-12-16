import { normaliseResponse, sha256 } from "./runfile.js";
/**
 * Return a transport that behaves exactly like `inner` and reports each message
 * to `sink`. A throwing sink never breaks the connection.
 */
export function tapTransport(inner, sink) {
    const see = (m, d) => {
        try {
            sink(m, d);
        }
        catch (e) {
            process.stderr.write(`[benchtop-tap] sink error: ${e?.message ?? e}\n`);
        }
    };
    const outer = {
        start: () => inner.start(),
        close: () => inner.close(),
        send: (message, options) => {
            see(message, "out");
            return inner.send(message, options);
        },
        setProtocolVersion: (v) => inner.setProtocolVersion?.(v),
    };
    Object.defineProperty(outer, "sessionId", { get: () => inner.sessionId, enumerable: true });
    inner.onmessage = (message, extra) => {
        see(message, "in");
        outer.onmessage?.(message, extra);
    };
    inner.onclose = () => outer.onclose?.();
    inner.onerror = (e) => outer.onerror?.(e);
    return outer;
}
/**
 * Pairs each tools/call request with the response that answers it, in the order
 * the responses arrive. Requests and responses are matched by id and by
 * direction, so a server-to-client request that reuses an id cannot be confused
 * with a tool call.
 */
export class CallRecorder {
    calls = [];
    serverInfo = null;
    pending = new Map();
    onCall;
    sink = (m, dir) => {
        const msg = m;
        if (typeof msg.method === "string" && msg.id !== undefined) {
            const key = `${dir}:${String(msg.id)}`;
            if (msg.method === "tools/call") {
                const p = msg.params ?? {};
                this.pending.set(key, { name: String(p.name), args: (p.arguments ?? {}), t0: performance.now(), kind: "call" });
            }
            else if (msg.method === "initialize") {
                this.pending.set(key, { name: "initialize", args: {}, t0: performance.now(), kind: "init" });
            }
            return;
        }
        if (msg.id === undefined || msg.method !== undefined || !("result" in msg || "error" in msg))
            return;
        const key = `${dir === "in" ? "out" : "in"}:${String(msg.id)}`;
        const req = this.pending.get(key);
        if (!req)
            return;
        this.pending.delete(key);
        if (req.kind === "init") {
            this.serverInfo = msg.result?.serverInfo ?? null;
            return;
        }
        const n = normaliseResponse(msg);
        const call = { name: req.name, args: req.args, ok: n.ok, result_sha256: sha256(n.text), body: n.body, ms: performance.now() - req.t0 };
        this.calls.push(call);
        this.onCall?.(call);
    };
    /** The last successful check_task body, as the live server returned it. */
    lastCheck() {
        for (let i = this.calls.length - 1; i >= 0; i--)
            if (this.calls[i].name === "check_task" && this.calls[i].ok)
                return this.calls[i].body;
        return null;
    }
    /** Calls in run-file form (no bodies, no timings). */
    records() {
        return this.calls.map(({ name, args, ok, result_sha256 }) => ({ name, args, ok, result_sha256 }));
    }
}
