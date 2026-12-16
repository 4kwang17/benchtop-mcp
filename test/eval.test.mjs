// Eval harness: recording, replay verification and scoring rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createBenchtop } from "../dist/server.js";
import { CallRecorder, tapTransport } from "../dist/record/tap.js";
import { RUN_FORMAT, readRun, writeRun } from "../dist/record/runfile.js";
import { replayCalls, firstDivergence } from "../dist/record/replay.js";
import { runScripted } from "../dist/eval/policies.js";
import { scoreEpisode, validateCalls, validateCheck } from "../dist/eval/score.js";
import { main as replayMain } from "../dist/commands/replay.js";
import { main as evalMain } from "../dist/commands/eval.js";

const fixture = (name) => join(import.meta.dirname, "fixtures", "runs", name);

/** Run main(argv) with console.log captured. */
async function capture(fn, argv) {
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    return { code: await fn(argv), out: lines.join("\n") };
  } finally {
    console.log = log;
  }
}

test("replay --verify passes on a recorded run and names the call a changed argument breaks", { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "benchtop-replay-test-"));
  const bt = createBenchtop({ port: 0, open: false, outDir: dir });
  const recorder = new CallRecorder();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await bt.server.connect(tapTransport(a, recorder.sink));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  try {
    const call = async (name, args = {}) => {
      const r = await client.callTool({ name, arguments: args });
      const body = JSON.parse(r.content.find((c) => c.type === "text").text);
      if (r.isError) throw new Error(body.message);
      return body;
    };
    await runScripted(call, "stack", 2, "state");
    const run = { format: RUN_FORMAT, benchtop_version: "test", node_version: process.version, mujoco_version: null, task: "stack", seed: 2, observe: "state", agent: "test", started_at: null, calls: recorder.records(), final: { check: recorder.lastCheck() } };
    const good = join(dir, "good.json");
    writeRun(good, run);
    const ok = await capture(replayMain, [good, "--verify"]);
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /all \d+ calls match/);

    const moves = run.calls.flatMap((c, i) => (c.name === "move_arm_to" ? [i] : []));
    const k = moves[1]; // the descent onto the block
    run.calls[k].args = { ...run.calls[k].args, x: run.calls[k].args.x + 0.01 };
    const bad = join(dir, "bad.json");
    writeRun(bad, run);
    const ko = await capture(replayMain, [bad, "--verify"]);
    assert.equal(ko.code, 1, ko.out);
    assert.match(ko.out, new RegExp(`call #${k + 1} move_arm_to\\(`));
  } finally {
    await client.close();
    await bt.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("floating @mujoco/mujoco range broke replay --verify of the committed results: pinned, and replay names a MuJoCo mismatch", { timeout: 120000 }, async () => {
  // "^4.1.0" let npx/setup installs resolve 4.2.0, under which 39 of the 84 committed run files diverged and 3 changed outcome
  const root = join(import.meta.dirname, "..");
  const pinned = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies["@mujoco/mujoco"];
  assert.match(pinned, /^\d+\.\d+\.\d+$/, `@mujoco/mujoco must be an exact version, got ${pinned}`);
  const recorded = new Set(
    readdirSync(join(root, "results")).flatMap((d) =>
      readFileSync(join(root, "results", d, "results.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).mujoco_version),
    ),
  );
  assert.deepEqual([...recorded], [pinned], "the committed results were recorded with the pinned MuJoCo");

  const dir = mkdtempSync(join(tmpdir(), "benchtop-mujoco-note-test-"));
  try {
    const other = join(dir, "other-mujoco.json");
    writeRun(other, { ...readRun(fixture("exploit-pick_place-s1.json")), mujoco_version: "0.0.0" });
    const r = await capture(replayMain, [other]);
    assert.match(r.out, new RegExp(`recorded with MuJoCo 0\\.0\\.0, replayed with ${pinned.replace(/\./g, "\\.")}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the scorer voids scene edits and camera episodes whose check_task lacks observe", { timeout: 120000 }, async () => {
  // recorded on 81ece71: the live server scored this remove + respawn as success
  const run = readRun(fixture("exploit-pick_place-s1.json"));
  assert.equal(run.final.check.success, true);
  const req = { task: "pick_place", seed: 1, observe: "state" };
  const rep = await replayCalls(run.calls);
  const s = scoreEpisode(run, req, rep, firstDivergence(run.calls, rep.calls));
  assert.equal(s.valid, false);
  assert.equal(s.success, false);
  assert.equal(s.score, 0);
  assert.ok(s.invalid_reasons.some((r) => /remove_object/.test(r)) && s.invalid_reasons.some((r) => /spawn_object/.test(r)), s.invalid_reasons.join("; "));

  // a start_task the server refused changed nothing; one after the episode started voids it
  const st = (args, ok) => ({ name: "start_task", args, ok, result_sha256: "x" });
  assert.deepEqual(validateCalls([st({ task_id: "pick_place", seed: "1" }, false), st({ task_id: "pick_place", seed: 1 }, true)], req), []);
  assert.match(validateCalls([st({ task_id: "pick_place", seed: 1 }, true), st({ task_id: "pick_place", seed: 2 }, false)], req).join(), /second start_task/);
  assert.match(validateCalls([st({ task_id: "pick_place", seed: 2 }, true)], req).join(), /seed 2, the episode is seed 1/);

  // a camera episode on a server that dropped the observe argument reports no metrics.observe
  const cam = { task: "stack", seed: 0, observe: "camera" };
  const check = { task: "stack", seed: 0, success: true, score: 1, metrics: { tool_calls: 12, collisions: 0 } };
  assert.match(validateCheck(check, cam, "replayed").join(), /observe "state", the episode is camera/);
  const camRun = { ...run, task: "stack", seed: 0, observe: "camera", calls: [{ name: "start_task", args: { task_id: "stack", seed: 0, observe: "camera" }, ok: true, result_sha256: "x" }], final: { check } };
  const cs = scoreEpisode(camRun, cam, { check, check_error: null, wall_s: 0 }, null);
  assert.equal(cs.valid, false);
  assert.equal(cs.success, false);
  assert.deepEqual(validateCheck({ ...check, metrics: { ...check.metrics, observe: "camera" } }, cam, "replayed"), []);
});

test("eval --agent scripted: proxy, run file, replayed score and scorecard", { timeout: 240000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), "benchtop-eval-test-"));
  try {
    const { code, out: log } = await capture(evalMain, ["--agent", "scripted", "--tasks", "stack", "--seeds", "1", "--out", out]);
    assert.equal(code, 0, log);
    const [line] = readFileSync(join(out, "results.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(line.success, true, JSON.stringify(line));
    assert.equal(line.valid, true);
    assert.equal(line.replay_matches, true);
    const run = readRun(join(out, line.run_file));
    assert.equal(run.calls[0].name, "start_task");
    assert.equal(run.final.check.success, true);
    assert.match(readFileSync(join(out, "scorecard.md"), "utf8"), /\| stack \| 1\/1 \|/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
