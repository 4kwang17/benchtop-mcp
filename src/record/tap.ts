// A JSON-RPC tap: wraps any MCP transport and shows every message that passes
// through it to a sink, without changing the traffic. CallRecorder is a sink
// that pairs tools/call requests with their responses.
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { normaliseResponse, sha256, type CallRecord } from "./runfile.ts";

/** "out": the wrapped transport sent the message; "in": it received it. */
export type TapDirection = "in" | "out";
export type TapSink = (message: JSONRPCMessage, direction: TapDirection) => void;

/**
 * Return a transport that behaves exactly like `inner` and reports each message
 * to `sink`. A throwing sink never breaks the connection.
 */
export function tapTransport(inner: Transport, sink: TapSink): Transport {
  const see = (m: JSONRPCMessage, d: TapDirection) => {
    try {
      sink(m, d);
    } catch (e) {
      process.stderr.write(`[benchtop-tap] sink error: ${(e as Error)?.message ?? e}\n`);
    }
  };
  const outer: Transport = {
    start: () => inner.start(),
    close: () => inner.close(),
    send: (message, options) => {
      see(message, "out");
      return inner.send(message, options);
    },
    setProtocolVersion: (v: string) => inner.setProtocolVersion?.(v),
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

export interface RecordedCall extends CallRecord {
  /** the normalised result body (first text item parsed as JSON), kept in memory only */
  body: unknown;
  ms: number;
}

/**
 * Pairs each tools/call request with the response that answers it, in the order
 * the responses arrive. Requests and responses are matched by id and by
 * direction, so a server-to-client request that reuses an id cannot be confused
 * with a tool call.
 */
export class CallRecorder {
  calls: RecordedCall[] = [];
  serverInfo: { name?: string; version?: string } | null = null;
  private pending = new Map<string, { name: string; args: Record<string, unknown>; t0: number; kind: "call" | "init" }>();
  onCall?: (call: RecordedCall) => void;

  readonly sink: TapSink = (m, dir) => {
    const msg = m as any;
    if (typeof msg.method === "string" && msg.id !== undefined) {
      const key = `${dir}:${String(msg.id)}`;
      if (msg.method === "tools/call") {
        const p = msg.params ?? {};
        this.pending.set(key, { name: String(p.name), args: (p.arguments ?? {}) as Record<string, unknown>, t0: performance.now(), kind: "call" });
      } else if (msg.method === "initialize") {
        this.pending.set(key, { name: "initialize", args: {}, t0: performance.now(), kind: "init" });
      }
      return;
    }
    if (msg.id === undefined || msg.method !== undefined || !("result" in msg || "error" in msg)) return;
    const key = `${dir === "in" ? "out" : "in"}:${String(msg.id)}`;
    const req = this.pending.get(key);
    if (!req) return;
    this.pending.delete(key);
    if (req.kind === "init") {
      this.serverInfo = msg.result?.serverInfo ?? null;
      return;
    }
    const n = normaliseResponse(msg);
    const call: RecordedCall = { name: req.name, args: req.args, ok: n.ok, result_sha256: sha256(n.text), body: n.body, ms: performance.now() - req.t0 };
    this.calls.push(call);
    this.onCall?.(call);
  };

  /** The last successful check_task body, as the live server returned it. */
  lastCheck(): unknown | null {
    for (let i = this.calls.length - 1; i >= 0; i--) if (this.calls[i].name === "check_task" && this.calls[i].ok) return this.calls[i].body;
    return null;
  }

  /** Calls in run-file form (no bodies, no timings). */
  records(): CallRecord[] {
    return this.calls.map(({ name, args, ok, result_sha256 }) => ({ name, args, ok, result_sha256 }));
  }
}
