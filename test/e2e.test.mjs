// End-to-end smoke test: the built server over stdio with the official SDK client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { solveStack } from "../examples/solve-stack.mjs";

test("stdio server: lists tools, solves the stack task, renders a camera view", { timeout: 240000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), "benchtop-e2e-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dirname, "..", "dist", "cli.js"), "--port", "0"],
    env: { ...process.env, BENCHTOP_OUT: out },
    stderr: "ignore",
  });
  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.ok(["move_arm_to", "gripper", "get_camera_view", "check_task"].every((n) => tools.some((t) => t.name === n)));

    const { score } = await solveStack(client, { seed: 1, log: () => {} });
    assert.equal(score.success, true, JSON.stringify(score.criteria));

    const res = await client.callTool({ name: "get_camera_view", arguments: { camera: "overhead", width: 320, height: 240 } });
    assert.ok(!res.isError, res.content[0].text);
    const img = res.content.find((c) => c.type === "image");
    assert.equal(img.mimeType, "image/png");
    const meta = JSON.parse(res.content.find((c) => c.type === "text").text);
    // the saved file is a PNG of the requested size (IHDR width and height, no ffprobe needed)
    const png = readFileSync(meta.saved_to);
    assert.equal(png.subarray(1, 4).toString("latin1"), "PNG");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [320, 240]);
  } finally {
    await client.close();
    rmSync(out, { recursive: true, force: true });
  }
});
