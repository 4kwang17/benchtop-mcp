# `benchtop-mcp eval`: replay-scored success rates for MCP agents

Branch `alpha/eval-harness` (with `alpha/honest-tasks` and `alpha/first-start` merged in), measured on 2026-12-17 on Linux, Node 26.15.0, Claude Code CLI 2.1.349, on a 20-core machine shared with other builds. Load averages are given next to timings.

![Left: the raw overhead image claude-haiku-5-5 received in camera mode (stack, seed 0, after parking the arm). Right: the spectator viewer at the end of the same episode, replayed from its run file.](eval-harness-haiku-camera-stack-s0.jpg)

*Stack, seed 0, `observe: "camera"`. Left: the unannotated overhead image claude-haiku-5-5 asked for after `set_joints {"preset": "park"}`. It got no object coordinates from any tool. Right: the last frame of `node scripts/record-demo.mjs --run results/2026-12-17-claude-haiku-5-5-camera/runs/stack-s0.json`, which replays the episode's 18 recorded calls in front of the viewer. The labels and coordinates are the viewer's spectator overlay; the agent never saw them. Haiku put the blue block on the orange one with a 1.03 mm offset (limit 9 mm).*

## What it does

One command runs an agent on benchtop tasks over several seeds and writes a per-task success table with Wilson 95% intervals:

```sh
npm run build
node dist/cli.js eval --agent claude --model claude-haiku-5-5 --observe camera --seeds 0-4 --max-budget-usd 0.5
node dist/cli.js eval --agent scripted --seeds 0-7        # reference policies, no model
node dist/cli.js replay results/<dir>/runs/stack-s0.json --verify
```

`benchtop-mcp eval` and `benchtop-mcp replay` run the same code: the bin is `dist/cli.js`, whose first-start dispatcher loads `dist/commands/<name>.js` (`--help` checked for both).

For every episode:

1. A new empty temporary directory and a new server process. The server runs behind a stdio recording proxy (`dist/record/proxy.js`), which passes every JSON-RPC message through unchanged and writes a `benchtop-run/1` file after each tool call.
2. `--agent claude` starts `claude -p` with the fixed prompt (v1, in each scorecard), benchtop as its only MCP server, built-in tools off, the user's existing Claude Code login, and `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` removed from its environment. `--agent scripted` runs the reference policies in `src/eval/policies.ts` through the same proxy.
3. The score is never what the agent saw. The run file is checked against the episode's rules, then its calls are replayed in a fresh in-process server (camera calls answered by a stub renderer, no browser), and the `check_task` appended to the replay is the score.

Outputs: `results.jsonl` (one line per episode), `scorecard.md`, and `runs/<task>-s<seed>.json`. With `--transcripts DIR` the raw `stream-json` output is also saved; it contains local paths, so it is not meant to be published.

### The run file

`benchtop-run/1` stores each call's name, arguments, ok flag and the SHA-256 of its normalised result: text parsed as JSON where possible, keys sorted, machine-dependent keys (`saved_to`, `rendered_by`, viewer URLs, wall-clock fields) removed, images dropped. It also stores the task, seed, observe mode, agent label, Node, MuJoCo and benchtop versions, and the last `check_task` the agent saw. It holds no images, file paths or transcript text.

### Rules that void an episode (it then counts as a failure)

- No `start_task` succeeded, or the first successful one asked for another task, seed or observe mode than the episode.
- After it: any `spawn_object`, `remove_object`, `reset_scene` (refused or not), or a second `start_task`.
- The replayed (or the live) `check_task` reports another task, seed or `metrics.observe` than requested. A server that ignored the `observe` argument reports no `metrics.observe`, which reads as `state`, so a camera episode on such a server is void.
- The agent timed out, ended in an error, or wrote no run file.

## Results

`results/` holds three result sets, each with its `results.jsonl`, `scorecard.md` and run files. All were recorded on commit `a4a15ac`. Later commits on this branch change only the replay note text, `record-demo` and documentation, not the server or the scorer.

| Row | Success | Wilson 95% CI | Mean score | Median calls | Camera views per episode (episodes with none) | Collisions | Invalid | Median wall s (total) | CLI list-price cost |
|---|---|---|---|---|---|---|---|---|---|
| scripted reference, state, 44 episodes | 44/44 | 92-100% | 1.00 | 12.0 | 0.00 (44) | 0 | 0 | 1.0 (48.2) | none |
| claude-haiku-5-5, state, 4 tasks × seeds 0-4 | 20/20 | 84-100% | 1.00 | 12.5 | 0.05 (19) | 6 | 0 | 18.3 (582.5) | $0.115 |
| **claude-haiku-5-5, camera, 4 tasks × seeds 0-4** | **16/20** | **58-92%** | 0.94 | 17.5 | 6.05 (0) | 25 | 0 | 35.7 (1,058.9) | $0.261 |

Per task, camera mode:

| Task | Success | Wilson 95% CI | Mean score | Median calls | Camera views per episode | What failed |
|---|---|---|---|---|---|---|
| pick_place | 5/5 | 57-100% | 1.00 | 14 | 4.4 | |
| stack | 4/5 | 38-96% | 0.90 | 18 | 5.4 | seed 2: the top block landed aligned (1.2 mm) but on its side (tilt 90°) |
| sort_by_colour | 2/5 | 12-77% | 0.85 | 84 | 12.6 | seeds 3 and 4: one red block left on the plate; seed 2: a red block left resting on the red bin's wall |
| wall_transfer | 5/5 | 57-100% | 1.00 | 13 | 1.8 | |

Commands (each episode was its own `eval` invocation with `--resume`, under the machine's shared job lock, and each had a fresh server):

```sh
node dist/cli.js eval --agent scripted --seeds 0-7 --out results/2026-12-17-scripted-state
node dist/cli.js eval --agent scripted --tasks stack --seeds 0-19 --resume --out results/2026-12-17-scripted-state
node dist/cli.js eval --agent claude --model claude-haiku-5-5 --observe state  --tasks <t> --seeds <s> --max-budget-usd 0.5 --resume --out results/2026-12-17-claude-haiku-5-5-state
node dist/cli.js eval --agent claude --model claude-haiku-5-5 --observe camera --tasks <t> --seeds <s> --max-budget-usd 0.5 --resume --out results/2026-12-17-claude-haiku-5-5-camera
```

Wall time: the scripted row took 69.2 s for 32 episodes and 24.0 s for 12 more, replays included (load 1.5-2.4). No Haiku episode came near the budget cap (most expensive: $0.063). Each seed ran once, so run-to-run sampling variance is not measured.

**Scripted reference.** 44/44: stack seeds 0-19 and the other three tasks on seeds 0-7. No seed failed. The baseline at `3bca40f` (before the merge) was 37/37: stack 13/13, the others 8/8. The policies read poses, so `--agent scripted --observe camera` is refused with a message; `examples/solve-stack-vision.mjs` is the pixels-only stack reference (honest-tasks: 100/100 held-out seeds).

**State mode saturates.** 20/20 in this sample, and 19/20 at `8ddddf8` (CLI 2.1.348; the failure was wall_transfer seed 2 at 0.6). 19 of 20 episodes looked at no image. In state mode `start_task` hands out exact poses, so the row measures coordinate following, not perception.

**Camera mode is the decisive row.** In camera mode every episode looked at least once (1 to 27 views, 6.05 on average), 4 of 20 parked the arm first, and 7 asked for `annotate: true`, which the server overrode with raw pixels. All four failures are camera-mode episodes. The measured facts and their limits:

- Neon's criterion (above 90% success = saturated, below 5% = collapsed). State row: 100%, **saturated**. Camera row: 80% is neither saturated nor collapsed by its point estimate. But its 95% interval (58-92%) still reaches past 90%, so 20 episodes cannot rule out saturation. Per task, pick_place and wall_transfer are 5/5 even in camera mode. All of the discrimination comes from sort_by_colour (2/5) and stack (4/5).
- State 20/20 against camera 16/20: Fisher's exact test, two-sided p = 0.106. With 20 episodes per row the difference is not significant at the 5% level.
- One model was measured. "Discriminates between models" needs at least a second model on the same seeds, and that is not measured here.

So camera mode makes the agent perceive, and claude-haiku-5-5 still succeeds 80% of the time in this sample. Calling benchtop a benchmark that separates agents is **not supported yet**. What is supported: camera mode is harder than state mode for claude-haiku-5-5, and sort_by_colour carries the signal.

### Isolation preflight, every Haiku episode (40/40)

- The init event listed only `mcp__benchtop__*` tools (13 of them) in 40/40 episodes, and the benchtop server was connected at init in 40/40.
- `apiKeySource` was `none` (the CLI's own subscription login) in 40/40. Neither `ANTHROPIC_API_KEY` nor `ANTHROPIC_AUTH_TOKEN` was set in the launching shell, and `childEnv()` removes both in any case. No hooks ran, no skills were listed, and no CLAUDE.md or AGENTS.md was visible from the episode directory. The auto-memory directory is keyed by the new temporary directory and was purged after each episode (`claude purge`).
- `metrics.observe` in the replayed `check_task` equalled the requested mode in 20/20 state and 20/20 camera episodes (the `check_observe` field, counted in each scorecard), and 44/44 scripted.
- Confounds that remain, listed in each scorecard: eight `cc-plugin-*` plugins ship with the CLI and are still reported at init. The two "slash commands" listed are benchtop's own MCP prompts (`try_task`, `tour`); `-p` mode never invokes them. `--safe-mode` would drop the plugins, but on CLI 2.1.348 it also dropped the `--mcp-config` server (init listed no tools), so it is not used. That was not re-checked on 2.1.349.

## Integrity checks

| Check | Result |
|---|---|
| `replay --verify` on every committed run file, Node 26.15.0 (the recording version) | 84/84 pass (44 scripted + 20 state + 20 camera); 66.0 s for the first 64, 22.4 s for the 20 camera files |
| A run with one changed argument | exits 1 and names `call #k move_arm_to(...)` (test `replay --verify passes on a recorded run and names the call a changed argument breaks`) |
| The exploit fixture `test/fixtures/runs/exploit-pick_place-s1.json` (remove + respawn in the zone, recorded on `81ece71`, where the live `check_task` said success) | scored invalid, success false, score 0, with both scene edits named (test `the scorer voids scene edits ...`) |
| The agent's own last `check_task` against the replayed one | same success flag in 84/84 episodes; the agent's value is only informational |

**Proxy overhead.** Scripted stack seed 3, the 12 calls through the SDK client over stdio, 7 paired repetitions after one warm-up each, alternating order (scratch script `proxy-overhead.mjs`, load 1.3-1.5). Direct: median 0.962 s from spawn to close (connect 0.119 s, episode 0.824 s). Through the proxy: median 1.037 s (connect 0.185 s, episode 0.828 s). So the proxy costs about 66 ms once, for its own process start, and about 0.4 ms per call. The proxy runs had more spread: episode 0.821-0.976 s against 0.815-0.828 s direct.

## Determinism across Node versions

A replay is exact only on the Node major version it was recorded on. All 84 committed run files were recorded on Node 26.15.0 and replayed with Node 20.19.6 and 26.15.0 (scratch script `xruntime.py`):

| Run files | Every call matches on 26.15.0 | Every call matches on 20.19.6 | `check_task` JSON equal, 20 vs 26 | success and score equal, 20 vs 26 |
|---|---|---|---|---|
| scripted, 44 | 44/44 | 21/44 | 27/44 | 44/44 |
| Haiku state, 20 | 20/20 | 11/20 | 14/20 | 20/20 |
| Haiku camera, 20 | 20/20 | 10/20 | 12/20 | **18/20** |

The earlier measurement at `3bca40f` (37 scripted files): 20/37 diverged on Node 20, 14/37 ended with different `check_task` JSON, and success was equal in 37/37. Most differences are sub-millimetre (stack offsets such as 0.863 against 0.820 mm, or sim time 9.148 against 9.150 s), but contact counts can change too (Haiku camera sort seed 1: 9 collisions on Node 20, 6 on Node 26, both successes). Two long, contact-heavy camera episodes changed outcome: Haiku sort_by_colour seeds 2 and 4 are failures (0.75) on the recording version and successes on Node 20. **A scorecard is therefore reproducible only on the Node major it was recorded with.** `replay` prints a note when the versions differ, and `eval` always replays with the Node it recorded with.

**A likely cause, tested.** A probe of 18 `Math` functions on 200,000 fixed inputs found one that differs between the two Node versions: `Math.pow`, which is also what `**` computes. The arm's minimum-jerk motion profile uses `t ** 3`, `t ** 4` and `t ** 5` (`src/sim/world.ts:668`). In a scratch copy of `dist/`, that line was rewritten with multiplications (`t3 = t * t * t`) and nothing else was changed. Then:

- all 84 files give byte-identical `check_task` JSON on Node 20.19.6 and 26.15.0, and the first call that differs from the recording is the same on both (84/84);
- 44 scripted episodes recorded with that copy on Node 26 replay call for call on Node 20 (44/44 match);
- the README hero, `solve-stack --seed 3` (without `--views`), gives identical output on both Node versions with the copy, with an offset of 0.821 mm (0.820 mm before).

The fix belongs in `src/sim/world.ts`, outside this package. Applying it changes the physics slightly, so these run files would no longer verify, and the Haiku rows would need to be recorded again (about 30 minutes of episodes at about $0.4 list price). With the copy, 17 of the 20 recorded camera call sequences succeed on both versions. Those are open-loop replays of decisions taken on the old physics, not new episodes.

## Recording a run as a video

`node scripts/record-demo.mjs --run RUN.json --out DIR [--gif-max-mb N]` replays a run file in front of the live viewer, checks every result against the recording, and writes `demo.mp4` (1280×720), `demo.gif` (800 px wide) and the last image of each camera. `--gif-max-mb` (new) re-encodes the GIF with 96 or 64 colours, then at 8 or 6 fps, until it fits. Without the flag the encode is unchanged (fps 10, 128 colours).

| Render (each under the shared job lock) | Result | Wall | Video | GIF | MP4 |
|---|---|---|---|---|---|
| `--run .../claude-haiku-5-5-camera/runs/stack-s0.json --gif-max-mb 3.5` | 18/18 calls match; recorded and replayed `check_task` identical (success, score 1) | 19.95 s (load 0.73) | 13.5 s | 3.26 MB (96 colours; 3.66 MB at 128) | 1.22 MB |
| default (scripted stack seed 3), after the change | success, score 1 | 16.62 s (0.94) | 11.5 s | 3.49 MB | 1.09 MB |
| default, before the change, same session | success, score 1 | 16.61 s (1.64) | 11.5 s | 3.51 MB | 1.09 MB |
| original `81ece71` script in a `git archive` copy, same session | success, score 1 | 16.80 s (1.55) | 11.5 s | 3.50 MB | 1.11 MB |
| committed `docs/demo.*` (earlier session) | | | 12.7 s | 3.16 MB | 0.99 MB |

The default render matches the unmodified `81ece71` script within 0.1% (GIF) and 1.1% (MP4) in the same session. Against the committed hero it is 9.4% shorter, and its GIF is 10.4% and its MP4 10.0% larger. The original script is just as far off today, so the gap comes from the session (frame timing), not from this branch. The Haiku render above was not committed in this package; the integration into `main` later re-rendered it (with the recorder's own `get_state` call removed from the notebook) as the README hero. Nothing under `docs/` was changed except this page and its 50 KB image.

## Core baseline, before and after

`node examples/solve-stack.mjs --seed 3 --views` (with `--server "node dist/cli.js --out <scratch>"` so renders stay out of `/tmp`), each run under the shared job lock, timed inside it:

| Tree | Result | Wall (load) |
|---|---|---|
| `c3ce2a0`, before the merge | success, score 1, 17 call lines, offset 0.82 mm | 1.85, 1.89, 1.84 s (4.38) |
| `b747451`, after merging honest-tasks and first-start | the same lines; `check_task` adds `"observe": "state"` | 4.46 s (Chrome cold, 2.71), 1.84, 1.83 s (2.65) |
| `0fcfdd7`, after this package | identical to the line above | 4.40 s (cold, 1.26), 1.84, 1.79 s (1.48) |

`npm test` on the final tree, run once: 17/17 pass (the 3 eval tests among them), 8.30 s of tests, 8.67 s with the build (load 1.35). `test/eval.test.mjs` still has 3 cases, and no dependency was added.

## What is new, and what is not

**Claim (falsifiable).** One command gives a per-task success table with Wilson 95% intervals for Claude Code with no API key, on the existing subscription login. Measured on a shared 20-core Linux desktop, not a laptop. State mode needs no browser or GPU. The camera renders here came from headless Chrome on its EGL (GPU) backend; the SwiftShader CPU fallback was not measured in this package. Every score is re-derived by replaying the recorded calls in a fresh server, on the Node version that recorded them. Runs that edit the scene, change the task, seed or observe mode, or call `start_task` twice are void. Measured above: 84/84 replays exact, 40/40 Haiku episodes isolated, the exploit fixture voided.

**Not new:**

| Prior art | What it already does | Difference |
|---|---|---|
| [vals-ai/robo-bench-public](https://github.com/vals-ai/robo-bench-public) (0 stars; created 2026-11-09, last push 2026-11-19) | A Claude Code harness (`rbench agent ... --harness claude-code`), a camera-only `--vision` setting, and `rbench verify`, which re-simulates episodes from recorded motor commands. | No licence detected by the GitHub API, and the README says "please don't redistribute". An HTTP referee and a robot CLI, not MCP. |
| [MCP-VCR/mcp-vcr](https://github.com/MCP-VCR/mcp-vcr) (5 stars, MIT, created 2026-05-16) and [qmmughal/mcp-vcr](https://github.com/qmmughal/mcp-vcr) (2 stars, MIT, created 2026-12-10) | Record and replay stdio MCP traffic. | Regression testing of servers. They do not score an episode. |

(Stars and dates: `gh api repos/<owner>/<repo>` on 2026-12-17.)

What this package adds is the combination: MIT licence, an MCP-native recording proxy that works with any stdio MCP client, scores that never come from the agent, and a run file small enough to publish (results here: 704 KB for 84 episodes).

## Limitations

- One model, five seeds per task, one sample per seed. The intervals are wide, and model-to-model discrimination is not measured.
- Replays are exact only on the recording Node major (see above). MuJoCo WASM 4.1.0 was the only engine version tested.
- `--agent claude` was tested only with Claude Code 2.1.349 on Linux. The CLI's built-in plugins cannot be switched off from the command line.
- Camera calls are replayed against a stub renderer. Pixels are neither hashed nor reproduced: the score depends only on physics and arguments, but what the agent saw is only in the transcript.
- The run file proves which calls were made and what they returned. It cannot prove that a human did not drive the client. The trust boundary is the harness that launches the agent.
- Cosmetic bug found while reading failures (owned by `src/sim/tasks.ts`, not changed here): when a block rests on the rim of its own bin, the sort criterion's detail reads `in bin_red (wrong bin)`. Replaying Haiku camera sort seed 2 puts `red_2` at (0.150, 0.124, 0.035): inside the red bin's footprint, but on its wall (z 0.035) and less than 5 mm inside the edge. Failing it is correct; only the wording is wrong.
