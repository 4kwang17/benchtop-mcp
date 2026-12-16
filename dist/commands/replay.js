#!/usr/bin/env node
// benchtop-mcp replay RUN.json [--verify] [--json]
//
// Re-runs a benchtop-run/1 file's tool calls in a fresh in-process server and
// prints the authoritative check_task. --verify also compares every call's
// normalised result hash with the recording and exits 1 at the first call that
// differs, naming it.
import { readRun } from "../record/runfile.js";
import { firstDivergence, replayCalls } from "../record/replay.js";
import { isEntry } from "../record/entry.js";
const HELP = `Usage: benchtop-mcp replay RUN.json [--verify] [--json]

Replays the recorded tool calls in a fresh server (no browser needed; camera
calls hit a stub renderer), then calls check_task and prints its result.

  --verify   compare each call's result hash with the recording; exit 1 and
             name the first call that differs
  --json     print one JSON object instead of text`;
export async function main(argv) {
    const files = [];
    let verify = false;
    let json = false;
    for (const a of argv) {
        if (a === "--verify")
            verify = true;
        else if (a === "--json")
            json = true;
        else if (a === "-h" || a === "--help") {
            console.log(HELP);
            return 0;
        }
        else if (a.startsWith("-")) {
            console.error(`replay: unknown option ${a}\n\n${HELP}`);
            return 2;
        }
        else
            files.push(a);
    }
    if (files.length !== 1) {
        console.error(`replay: give exactly one run file\n\n${HELP}`);
        return 2;
    }
    let run;
    try {
        run = readRun(files[0]);
    }
    catch (e) {
        console.error(`replay: ${e.message}`);
        return 2;
    }
    const rep = await replayCalls(run.calls);
    const div = firstDivergence(run.calls, rep.calls);
    const identical = div ? div.index : run.calls.length;
    if (json) {
        console.log(JSON.stringify({ file: files[0], calls: run.calls.length, identical_prefix: identical, first_divergence: div, check: rep.check, check_error: rep.check_error, wall_s: +rep.wall_s.toFixed(3), node_version: rep.node_version, benchtop_version: rep.benchtop_version, mujoco_version: rep.mujoco_version }));
    }
    else {
        console.log(`replayed ${run.calls.length} calls of ${run.task ?? "?"} seed ${run.seed ?? "?"} (${run.agent}) in ${rep.wall_s.toFixed(2)} s on node ${rep.node_version}`);
        if (rep.check)
            console.log(`check_task: success=${rep.check.success} score=${rep.check.score} tool_calls=${rep.check.metrics?.tool_calls} collisions=${rep.check.metrics?.collisions}`);
        else
            console.log(`check_task: ${rep.check_error}`);
        const major = (v) => (v ?? "").split(".")[0];
        if (run.node_version && major(run.node_version) !== major(rep.node_version)) {
            console.log(`note: recorded on node ${run.node_version}, replayed on ${rep.node_version}. Replays are exact only on the recording Node major: elsewhere poses can differ slightly and long contact-heavy episodes can change outcome, so --verify may flag unchanged calls and the score may differ (docs/features/eval-harness.md).`);
        }
        if (run.mujoco_version && rep.mujoco_version && run.mujoco_version !== rep.mujoco_version) {
            console.log(`note: recorded with MuJoCo ${run.mujoco_version}, replayed with ${rep.mujoco_version}. Another MuJoCo build changes the physics, so --verify may flag unchanged calls and the score may differ; benchtop pins @mujoco/mujoco to the version its committed results were recorded with.`);
        }
        if (verify) {
            if (!div)
                console.log(`verify: all ${run.calls.length} calls match the recording`);
            else {
                console.log(`verify: call #${div.index + 1} ${div.name}(${JSON.stringify(div.args)}) differs from the recording`);
                console.log(`  recorded: ok=${div.recorded.ok} sha256=${div.recorded.result_sha256.slice(0, 16)}`);
                console.log(`  replayed: ok=${div.replayed.ok} sha256=${div.replayed.result_sha256.slice(0, 16)}`);
                console.log(`  replayed result: ${div.replayed.result}`);
            }
        }
    }
    return verify && div ? 1 : 0;
}
if (isEntry(import.meta.url)) {
    main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
        console.error(e?.stack ?? e);
        process.exit(2);
    });
}
