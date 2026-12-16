import { test } from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { ViewerHub } from "../src/viewer/hub.ts";

test("the viewer websocket refuses pages from other origins", async () => {
  const hub = new ViewerHub();
  const url = await hub.start(0);
  const ws = new WebSocket(url.replace("http", "ws") + "ws", { origin: "https://example.com" });
  const code = await new Promise<number>((resolve) => ws.on("close", (c) => resolve(c)));
  assert.equal(code, 1008);
  await hub.stop();
});
