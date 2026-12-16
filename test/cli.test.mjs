// The CLI around the server: lazy --open, MCP prompts, the subcommand dispatcher.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = join(import.meta.dirname, "..");
const cli = join(root, "dist", "cli.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Preload that records the browser launches openInBrowser makes (a detached
// spawn with the viewer URL) instead of opening a real browser.
const STUB = `
import cp from "node:child_process";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
const real = cp.spawn;
cp.spawn = function (cmd, args = [], opts = {}) {
  if (opts && opts.detached && Array.isArray(args) && args.some((a) => /^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/$/.test(String(a)))) {
    appendFileSync(process.env.STUB_OPEN_LOG, cmd + "\\n");
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => child.emit("spawn"));
    return child;
  }
  return real.apply(this, arguments);
};
syncBuiltinESMExports();
`;

async function start(dir, name, args) {
  const log = join(dir, `${name}.log`);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", join(dir, "stub-open.mjs"), cli, "--port", "0", ...args],
    env: { ...process.env, STUB_OPEN_LOG: log, BENCHTOP_OUT: join(dir, "views") },
    stderr: "ignore",
  });
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(transport);
  const opens = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0);
  return { client, opens };
}

async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await sleep(50);
}

test("--open waits for the first tool call; --open=start opens at startup", { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "benchtop-cli-"));
  writeFileSync(join(dir, "stub-open.mjs"), STUB);
  const started = await Promise.allSettled([start(dir, "lazy", ["--open"]), start(dir, "eager", ["--open=start"]), start(dir, "tool", ["--open"])]);
  const [lazy, eager, viaTool] = started.map((s) => s.value);
  try {
    for (const s of started) if (s.status === "rejected") throw s.reason;
    await lazy.client.listTools();
    await lazy.client.getPrompt({ name: "tour" });
    await sleep(5000); // a session that never calls a benchtop tool
    assert.equal(lazy.opens(), 0, "--open opened a tab before any tool call");
    assert.equal(eager.opens(), 1, "--open=start should open at startup");

    await lazy.client.callTool({ name: "list_tasks", arguments: {} });
    await until(() => lazy.opens() > 0);
    await lazy.client.callTool({ name: "list_tasks", arguments: {} });
    await sleep(300);
    assert.equal(lazy.opens(), 1, "the first tool call opens exactly one tab");

    // when the first call is open_viewer, that tool opens the only tab
    await viaTool.client.callTool({ name: "open_viewer", arguments: {} });
    await sleep(500);
    assert.equal(viaTool.opens(), 1);
  } finally {
    await Promise.all([lazy, eager, viaTool].map((s) => s?.client.close()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prompts/list offers try_task and tour; try_task fills in the task and seed", { timeout: 30000 }, async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, "--port", "0"], stderr: "ignore" });
  const client = new Client({ name: "prompts", version: "1.0.0" });
  await client.connect(transport);
  try {
    const { prompts } = await client.listPrompts();
    assert.deepEqual(prompts.map((p) => p.name).sort(), ["tour", "try_task"]);
    const r = await client.getPrompt({ name: "try_task", arguments: { task_id: "stack", seed: "3" } });
    assert.match(r.messages[0].content.text, /start_task with \{"task_id": "stack", "seed": 3\}/);
    await assert.rejects(client.getPrompt({ name: "try_task", arguments: { task_id: "fly" } }), /unknown task_id/);
  } finally {
    await client.close();
  }
});

test("subcommands dispatch to commands/<name>.js; a missing one is a clear error", () => {
  const dir = mkdtempSync(join(tmpdir(), "benchtop-dispatch-"));
  try {
    // a copy of the CLI whose commands/ holds only a stub eval
    mkdirSync(join(dir, "dist", "commands"), { recursive: true });
    copyFileSync(cli, join(dir, "dist", "cli.js"));
    copyFileSync(join(root, "package.json"), join(dir, "package.json"));
    writeFileSync(join(dir, "dist", "commands", "eval.js"), `export async function main(argv) { process.stdout.write(JSON.stringify(argv)); return 7; }\n`);
    const run = (...args) => spawnSync(process.execPath, [join(dir, "dist", "cli.js"), ...args], { encoding: "utf8" });

    const ev = run("eval", "--tasks", "stack");
    assert.equal(ev.status, 7);
    assert.equal(ev.stdout, '["--tasks","stack"]');
    const rp = run("replay", "run.json");
    assert.equal(rp.status, 1);
    assert.match(rp.stderr, /this build has no replay command/);
    const bad = run("--bogus");
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /unknown argument: --bogus[\s\S]*Usage/);

    const setup = spawnSync(process.execPath, [cli, "setup", "--help"], { encoding: "utf8" });
    assert.equal(setup.status, 0);
    assert.match(setup.stdout, /--install/);
    // bug: `setup --install-dir` with no value installed into the current directory
    const noDir = spawnSync(process.execPath, [cli, "setup", "--install-dir"], { cwd: dir, encoding: "utf8" });
    assert.equal(noDir.status, 2);
    assert.match(noDir.stderr, /--install-dir needs a directory/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
