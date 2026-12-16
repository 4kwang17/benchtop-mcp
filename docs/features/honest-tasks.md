# Honest tasks: scores that need the arm, and a camera-only mode

Branch `alpha/honest-tasks`, measured against `81ece71` on 2026-12-17 (Node 26.15.0, Linux, 20 cores shared with six other builds; the load average is given next to every timing).

![Camera-only view of stack seed 3: pixels the vision script rejected are dimmed, white squares are its estimates of each block's top face](honest-tasks-vision-seed3.png)

*Stack, seed 3, `observe: "camera"`: the overhead frame the agent receives, with the pixels `examples/solve-stack-vision.mjs` rejected dimmed and its estimate of each block's top face drawn in white. Both estimates are within 0.25 mm of the true centres. Produced by `node examples/solve-stack-vision.mjs --seeds 3 --overlay seed3.png` (cropped).*

## What changed

1. **Scores come from the task's own objects.** `start_task` records the ids and the exact spawned instances of the task's objects (and the fixture ids). `check_task` scores only those. A task object that is gone, or was replaced by a new object with the same id, fails its criteria and scores 0. `sort_by_colour` scores `sorted / 4`, so the score is never `0/0` (`null`).
2. **No scene edits during a task.** While a task is running, `spawn_object` and `remove_object` return the error `task_active` ("call reset_scene to leave the task"). `reset_scene` still clears the task.
3. **`start_task` gains `observe: "state" | "camera"`.** The default, `state`, behaves as before. `camera` turns the task into a perception test:

   | Tool output | `observe: "state"` | `observe: "camera"` |
   |---|---|---|
   | object entries (`start_task`, `get_state`) | id, shape, colour, size, pos, yaw, upright, resting_on, inside, held | id, shape, color, size_m, held |
   | fixtures (zones, bins, walls) | poses | poses (unchanged) |
   | contacts in `get_state` | pair names + force | pair names + force (they never carried positions) |
   | collision errors | `... hit object "red_1" at (x, y, z)` | `... hit object "red_1"`; the arm's own `tcp` stays (proprioception) |
   | `get_camera_view` | `annotate` honoured (default on) | always raw pixels; the result says `"annotate": false` |
   | `start_task` result | unchanged | adds `cameras`: pose, `xmat`, `fovy_deg` and the pixel convention for `overhead`, `front` and `wrist`, read from the compiled MuJoCo cameras |
   | `check_task` | unchanged, can be called any number of times | the first call ends the episode: later calls return the same JSON, and `move_arm_to`, `set_joints`, `gripper` and `wait` return `episode_over` |
   | `check_task` metrics | adds `observe: "state"` | adds `observe: "camera"` and `contaminated`, plus a `clean_episode` criterion |

   **Contamination.** A camera-mode episode is contaminated if an earlier `start_task` with the same task and seed already ran in the same server process, in either mode. A state-mode run shows the layout through `get_state`. A camera-mode run shows it through the positions in its `check_task` details, or lets the agent practise on that seed. A contaminated episode reports `success: false`, `score: 0` and `contaminated: true`. For a clean result, restart the server or use another seed.
4. **`set_joints` preset `park`** (Rotation 0, Pitch -170, Elbow 30, Wrist_Pitch 0, Wrist_Roll -90 deg) folds the arm up behind the base, so the overhead camera sees the reachable plate. The overlap is measured below.
5. **`examples/solve-stack-vision.mjs`** is a scripted, pixels-only reference agent. It never reads an object pose from the server. Its helpers live in `examples/lib/`: `png.mjs` is a small PNG codec on `node:zlib`, `vision.mjs` holds the pinhole camera and the image operations, and `park-overlap.mjs` is the measurement behind the park numbers.
6. **Partial scores are rounded to 3 decimals** in `pick_place` and `wall_transfer`, as `stack` and `sort_by_colour` already were. On `81ece71`, claude-haiku-5-5's recorded `wall_transfer` seed 2 run scored `0.6000000000000001` (0.75 × 0.8 in floating point); it now scores `0.6`.
7. **`examples/solve-stack.mjs` no longer fails stack seeds 13 and 18.** After releasing the block it lifted to z 0.09 above the base. The top-down reach at that height is 0.13-0.20 m, and those bases sit 0.213 m and 0.220 m out, so the lift was refused (`unreachable`) and the script threw. When the lift is refused, it now moves to the `closest_reachable` point the error returns, as the vision example already did. Seeds whose lift succeeds send exactly the same calls as before.
8. **The determinism sentence in the server instructions is qualified**: "a seed plus the same calls gives the same result on the same Node.js version (other versions can differ)". The eval-harness package measured the cross-version gap, not this one: 20 of 37 scripted run files recorded on Node 26.15.0 diverge at some call under Node 20.19.6, and 14 of 37 end with a different `check_task` JSON (`success` agrees in 37/37).
9. **`spawn_object`'s description gives the jaw opening as about 0.095 m** (it said 0.09 m). `gripper`'s schema accepts widths up to 0.095 m, and the jaws physically open to 0.0967 m (`World.maxOpening()`).

`createBenchtop(opts)` still returns `{ server, hub, ready, shutdown }`. No dependencies were added.

### Try it

The call that starts a camera-only episode:

```json
{ "name": "start_task", "arguments": { "task_id": "stack", "seed": 7, "observe": "camera" } }
```

An example prompt for an MCP client (not measured here: the eval-harness package measures LLM agents):

> Start the benchtop task `stack` with seed 7 and `observe: "camera"`. Find the blocks only from `get_camera_view` images, using the camera model in the start_task result. Park the arm before taking the overhead picture. When you are done, call check_task once.

The scripted reference:

```sh
npm run build
node examples/solve-stack-vision.mjs --seeds 0-19              # 20 camera-mode episodes, then ground truth from a second, state-mode server
node examples/solve-stack-vision.mjs --seeds 3 --overlay o.png # one episode, its call log and an overlay image like the one above
```

It needs a Chrome/Chromium for the camera renders, the same as `get_camera_view` (`npx playwright install chromium` if none is found).

Every `get_camera_view` also saves its PNG, by default under the OS temp directory (`/tmp/benchtop-mcp` on Linux). The examples start the server with the MCP SDK's default environment, so a `BENCHTOP_OUT` set in your shell does not reach it. At 1280×960 each overhead PNG is about 2 MB, and 100 episodes leave about 400 MB there. To put them elsewhere, pass the directory to the server: `--server "node dist/cli.js --port 0 --out renders"` (checked on seed 3: both PNGs landed in the given directory).

## The claim, and what it is not

**Falsifiable claim.** On `81ece71`, `check_task` returns `success: true` with no arm motion: delete the task block and respawn it inside the target zone. After this change:

- every such sequence is refused with `task_active`, and scoring alone (the same edit made directly on the `World`, bypassing the tool guard) still reports `success: false`;
- honest call sequences give byte-identical `check_task` JSON, apart from the added `metrics.observe` and partial scores rounded to 3 decimals;
- in camera mode, no tool output before `check_task` reveals an object's position or yaw, apart from the arm's own pose. The arm can still find an object by touch, as a real arm can;
- a pixels-only scripted agent can solve `stack` in camera mode. Measured: 20/20 development seeds and 100/100 held-out seeds (Wilson 95% CI 96.3-100%), with a median localisation error of 0.21 mm on the held-out set.

**Not new:** a camera-only robot benchmark, or publishing camera intrinsics to the agent. The defensible part is the combination: MIT licence, one `npx` command, deterministic per seed, and MCP-native.

| Prior art | What it does | Difference |
|---|---|---|
| [vals-ai/robo-bench-public](https://github.com/vals-ai/robo-bench-public) (0 stars, created 2026-11-09, last push 2026-11-19) | "Sensors and cameras only" control with a referee. Its `ROBOT.md` gives camera mounts and intrinsics. | No licence detected by the GitHub API, and the README says "please don't redistribute". Python, 180 s real-time episodes. |
| [EmbodiedBench/EmbodiedBench](https://github.com/EmbodiedBench/EmbodiedBench) (370 stars, created 2025-02-12) | Vision-driven manipulation and navigation for multimodal LLMs. | Three conda environments, CoppeliaSim 4.1 for EB-Manipulation, an X server for headless runs. |
| [asheth2310/inspect-robots-mujoco](https://github.com/asheth2310/inspect-robots-mujoco) (0 stars, MIT, created 2026-11-28) | Laptop MuJoCo push task for Inspect Robots. | Python, a pusher and no gripper arm. Not an MCP server. |

(Stars and dates from `gh api repos/<owner>/<repo>` on 2026-12-17.)

## Core baseline, before any edit (`81ece71`)

| Command | Result | Wall time (load average), first session | Re-measured before this pass's edits |
|---|---|---|---|
| `npm test` | 6/6 pass | 2.70 s (1.52) | 2.43 s (0.59) |
| `node examples/solve-stack.mjs --seed 3 --views` | success true, score 1, 17 calls, offset 0.82 mm | 2.64 s and 2.12 s (1.72) | 4.36 s (Chrome cold) and 1.77 s (2.13) |
| solve-stack seeds 0-12 over one stdio server (`capture.mjs`, a scratch script) | 13/13 success | 118-276 ms per episode, 4.53 s total (5.29) | 92-196 ms per episode, 3.67 s total with seed 3 `--views` (1.14) |
| solve-stack seeds 0-19 over one stdio server (`seeds.mjs`, a scratch script) | **18/20**: seeds 13 and 18 throw `unreachable` at the retreat | not run | 3.58 s total (1.77) |

The critic measured 2.00 and 2.02 s for the hero command at load 0.76. The first session's numbers are slower because the machine was busier. The re-measurement ran on a fresh `git archive 81ece71` copy.

## Exploit probes, before and after

An in-process server driven by the SDK client over `InMemoryTransport`, using the same call sequences on both trees (`probe2.mjs`, a scratch script; the regression tests below cover the same rules). Each probe ran twice: through the MCP tools, then with the same edit made directly on the `World` (`world.removeObject` / `world.spawnObject`), which bypasses the tool guard and tests scoring alone. On `81ece71` both paths give the same verdicts, because nothing guards the tools there.

| Probe | `81ece71` | this branch, through the tools | this branch, scoring alone |
|---|---|---|---|
| pick_place s1: `remove_object` + `spawn_object` at the zone centre | both ok, **success true, score 1, 3 tool_calls** | both `task_active`; success false, score 0.175 (distance partial credit, block untouched) | success false, score 0 |
| wall_transfer s1: the same | both ok, **success true, score 1** | both `task_active`; success false, score 0 | success false, score 0 |
| sort_by_colour s1: `remove_object` × 4 | all ok, **success true, score null** | all `task_active`; success false, score 0 | success false, score 0 |
| stack s1: remove the top block, respawn it above the base (control) | both ok, success false, score 0.25 | both `task_active`; success false, score 0.047 | success false, score 0 |
| sort_by_colour s2: spawn a green block (no green bin) | ok, then `check_task` → **`internal`: Cannot read properties of undefined (reading 'pos')** | `task_active`; success false, score 0 | success false, score 0 |
| pick_place s3: remove the task block | ok, then `check_task` → **`internal`: Cannot read properties of undefined (reading 'size')** | `task_active`; success false, score 0.251 | success false, score 0 |

The `internal` errors were caught by the tool wrapper, so the server kept running. On this branch no probe produces an `internal` error and every score is a number in [0, 1].

The stack control did not succeed on `81ece71` only by accident. `check()` took the top and base ids from the scene's insertion order, so the respawned block swapped roles. Scoring by recorded ids fixes the role swap. Comparing the spawned instance, not only the id, keeps the respawn from counting.

### Regression tests (`test/tasks.test.ts`)

| Test | `81ece71` | this branch |
|---|---|---|
| `pick_place respawn in zone is not success` | fails: `"success":true,"score":1` | passes |
| `sort with every block removed is not success` | fails: `"success":true,"score":null` | passes |
| `wall_transfer partial score is rounded` | fails: `actual: 0.6000000000000001, expected: 0.6` | passes |
| `solve-stack retreat out of reach on stack seeds 13 and 18` | fails: `target (0.167, 0.132, 0.09) is unreachable ... too far: 0.213 m from the base axis` | passes |
| `camera mode reveals no object pose before check_task` | fails | passes |

On `81ece71` (this test file copied into a `git archive` copy): 0/5 pass. On this branch: 5/5. The full suite (`npm test`) passes 11/11; timings are in the last section.

`wall_transfer partial score is rounded` replays claude-haiku-5-5's recorded `wall_transfer` seed 2 calls from the eval harness (minus its one `get_state` call; without it the score on `81ece71` is still `0.6000000000000001`): the block ends in `zone_B` after one wall collision. `solve-stack retreat ...` runs `solveStack` from the example on an in-process server. The pick_place test also asserts the rounded partial score, 0.175.

The pick_place and sort regression tests also bypass the tool guard. They remove or respawn objects directly on the `World` and check that scoring alone still says `success: false` (and `score: 0` for sort).

The camera-mode test covers all four tasks at seed 0. It checks that:

- (a) object entries in `start_task` and `get_state` have exactly `{id, shape, color, size_m, held}`;
- (b) contacts have exactly `{pair, force_n}`;
- (c) with the jaws closed, a linear `move_arm_to` down onto the first block returns `collision` with no `at (` in the message;
- (d) every (x, y) number pair in the `start_task`, `get_state`, `gripper` and collision outputs is at least 1 mm from every true object centre. Pairs come from numeric arrays, `{x, y}` objects and numbers inside strings; the `tcp` block is skipped;
- (e) `spawn_object` and `remove_object` return `task_active`;
- `get_camera_view` asked for `annotate: true` reaches the renderer with `annotate: false`;
- (f) after `check_task`, `wait` returns `episode_over` and a second `check_task` is byte-identical;
- (g) on a fresh server, `start_task(stack, 0)` in state mode (whose result has no `cameras` key), then `start_task(stack, 0, camera)`, gives `contaminated: true, success: false`.

**Mutation checks.** Each rule was removed from the source in turn (in a scratch copy of the final code) and the camera-mode test re-run. It failed for all 7 mutations, and passes on the unmutated code:

- objects keep their poses;
- the contact point stays in collision errors;
- `annotate` is honoured;
- there is no contamination check;
- there is no freeze after `check_task`;
- there is no scene-edit guard;
- an object centre is leaked inside a camera note string, which only (d) can catch.

## Honest runs are unchanged

Measured on the final code of this branch, against the `git archive 81ece71` copy, at load 1.1-4.5.

- **solve-stack seeds 0-12:** 13/13 success after the change, the same as before. All 13 `check_task` JSON strings, plus the seed 3 `--views` run, are **byte-identical** to `81ece71` once `,"observe":"state"` is removed (14/14). The seed 3 diff, split at commas:

  ```diff
  23c23,24
  < "drops":0}}
  ---
  > "drops":0
  > "observe":"state"}}
  ```

- **solve-stack seeds 0-19:** 18/20 on `81ece71`, **20/20** on this branch. For the 18 seeds that already succeeded, both the call log (every call line, with its arguments, as the example prints it) and the `check_task` JSON are byte-identical after removing `observe` (18/18 each). Seeds 13 and 18 now take 15 calls instead of the usual 14: the refused lift, then a lift to the suggested point, (0.155, 0.122, 0.09) and (0.193, 0.038, 0.09). Both stacks pass all criteria.
- **The README hero command**, `node examples/solve-stack.mjs --seed 3 --views`: the same 17 call lines and the same `check_task` JSON (success, score 1, offset 0.82 mm, 16 `tool_calls`), apart from `"observe": "state"`. The hero media therefore still show what the example does.
- **Recorded real-agent runs.** The scout's three Claude Haiku call logs (stack s3, wall_transfer s2, sort_by_colour s5: 14 + 13 + 46 = 73 calls) were replayed call by call on both trees. 73/73 outputs are identical, after removing `metrics.observe`, the viewer URL and the PNG path and renderer fields.
- **The eval harness's recorded episodes**: 20 claude-haiku-5-5 state-mode episodes and 37 scripted ones, 1,040 calls in all, replayed call by call on both trees (`replay-eval.mjs`, a scratch script). `81ece71` reproduces the recorded final `success` and `score` of all 57. On this branch, **1,039/1,040 outputs are byte-identical** after removing `metrics.observe`. The one difference is the intended rounding: Haiku `wall_transfer` s2's `check_task` scores `0.6` instead of `0.6000000000000001`. The two camera renders in these logs were stubbed, since a render does not step the physics. Each process replays 8 episodes: on both trees, about 40 servers created in one process exhaust MuJoCo's 2 GB WASM heap.
- **tools/list** (default mode) changes in only four places:
  - the `task_active` sentence at the end of the `spawn_object` and `remove_object` descriptions;
  - `park` in `set_joints`: the enum value, its parameter description and one sentence in the tool description;
  - the new `observe` parameter of `start_task`;
  - the jaw opening in `spawn_object`'s description: 0.09 m became 0.095 m.

  No camera numbers appear in any description. They appear only in the camera-mode `start_task` result. The diff, shortened:

  ```diff
  -  ...the jaws open to about 0.09 m. ...Errors: off_bench, collision (overlaps another object or the robot base), bad_size.
  +  ...the jaws open to about 0.095 m. ...Errors: off_bench, collision (overlaps another object or the robot base), bad_size. While a task is running this returns error task_active (call reset_scene to leave the task).
  -  "Delete an object from the scene by id (see get_state for ids). Fixtures created by tasks cannot be removed."
  +  "Delete an object from the scene by id (see get_state for ids). Fixtures created by tasks cannot be removed. While a task is running this returns error task_active (call reset_scene to leave the task)."
  -  ...preset='home' returns to the start pose. Errors: joint_limit, unknown_joint, collision.
  +  ...preset='home' returns to the start pose; preset='park' folds the arm up behind the base, out of the overhead camera's view of the reachable plate (lift the gripper clear of objects first). Errors: joint_limit, unknown_joint, collision.
  -  "home = gripper down above (0.19, 0, 0.08)"            enum ["home"]
  +  "home = ...; park = arm folded up behind the base, ..."  enum ["home", "park"]
  +  "observe": { "type": "string", "enum": ["state", "camera"], "description": "state (default): get_state reports every object's pose. camera: a perception test. ..." }
  ```

- **Server instructions** (the `initialize` result, not tools/list) change in one sentence:

  ```diff
  - Time only advances during tool calls, so a seed plus the same calls always gives the same result.
  + Time only advances during tool calls, so a seed plus the same calls gives the same result on the same Node.js version (other versions can differ).
  ```

## Park preset: how much of the plate the arm hides

`node examples/lib/park-overlap.mjs` (640×480, the default render size) projects through the overhead model that camera-mode `start_task` publishes. The "plate" is the reachable annulus (r 0.06-0.27 m, ±110°), on the plate (z = 0, 111,594 px) and on the 30 mm block-top plane (z = 0.03, 121,510 px).

| Arm footprint in the image | home, z = 0 / 0.03 | park, z = 0 / 0.03 |
|---|---|---|
| one box around all moving-link geoms (`geom_xpos ± rbound`) | 71,976 / 74,933 px | 41,369 / 43,196 px |
| union of per-geom boxes (`geom_xpos ± rbound`) | 71,976 / 74,933 px | 16,670 / 17,526 px |
| visual-mesh silhouette (triangles rasterised) | 12,108 / 12,258 px | **0 / 0 px** |
| fixed base link: per-geom boxes / silhouette | 15,240 / 0 px | 15,240 / 0 px |

The bounding-sphere boxes are loose: `rbound` is 0.075-0.101 m for the base and shoulder links. In the park pose the union of boxes is mostly the shoulder link (`Rotation_Pitch`), which sits on the base and moves only with base rotation. The rendered arm covers none of the annulus after park. Its shadow falls behind the base, at bearings beyond about -119° in the render I inspected, and the same shadow is in the empty-plate reference. From home, `park` takes 1.2 s of sim time with no collision, and `move_arm_to` returns to work from it with a joint path. Before parking from a low pose, lift the gripper first: the joint path can sweep through nearby blocks.

## Pixels-only baseline: stack in camera mode

The command for the required set, and its result on the final code:

```sh
node examples/solve-stack-vision.mjs --seeds 0-19 --json results.json
```

| Seeds, image | Success (Wilson 95% CI) | Localisation error: median / p90 / max | Yaw error: median / p90 / max | Calls per episode | Wall time (load average) |
|---|---|---|---|---|---|
| 0-19, 1280×960 | **20/20** (83.9-100%) | 0.19 / 0.27 / 0.43 mm (n = 40 blocks) | 0.06° / 0.24° / 1.00° | 15 in every episode | 13.7 s for the 20 episodes plus ground truth; median 0.41 s per episode (2.35) |

Every block was found. The worst estimate was seed 18's `orange_1`: 0.43 mm and 1.0°. No episode was contaminated.

**Method.** For each seed, on one camera-mode server:

1. `reset_scene(seed)`, then `set_joints park`, then an overhead image: the empty-plate reference. No `remove_object`.
2. `start_task(stack, seed, observe camera)`, then `park`, then an overhead image.
3. Locate the blocks:
   - background subtraction: a channel changed by 40 or more, minus shadow pixels (no brighter than the reference with the same colour balance, or near black);
   - 8-connected components of at least 30% of a block's expected top-face area;
   - the one-to-one hue assignment of the two named colours with the smallest total hue gap;
   - pixel centres projected through the published pinhole model onto the block-top plane;
   - a minimum-area rectangle. Yaw comes from its axes. The centre comes from the edges facing away from the camera's nadir, because the near edges also contain a sliver of side face.
4. Pick, place, `check_task`. That is 15 calls from `start_task` to `check_task`, plus 3 before it for the reference.
5. Only after all episodes, a second server in state mode replays `start_task` for each seed and reads the true poses to score localisation. The camera-mode server never runs a state-mode task.

**Development on these seeds, and a held-out check.** The pipeline was developed on seeds 0-19, so those numbers are not an unbiased estimate:

- First run: 20/20 success, but the median localisation error was 0.23 mm and the maximum 5.37 mm. A saturation threshold dropped the desaturated, lamp-lit tops of blue blocks, and some blobs were only the block's outline.
- Second run, with shadow rejection replacing that threshold: 19/20. A fixed 40° hue cap missed a purple block that renders at about 320° against a palette hue of 278°.
- Third run, with the one-to-one hue assignment: the result above.

Then seeds **20-119** were run once, unseen and with no further changes (`--seeds 20-119`):

| Seeds, image | Success (Wilson 95% CI) | Localisation error: median / p90 / max | Yaw error: median / p90 / max | Calls per episode | Wall time (load average) |
|---|---|---|---|---|---|
| 20-119, 1280×960 | **100/100** (96.3-100%) | 0.21 / 0.32 / 0.53 mm (n = 200 blocks) | 0.05° / 0.28° / 1.83° | 15 in every episode | 48.3 s for the 100 episodes plus ground truth; median 0.41 s per episode (2.19) |

Every block was found. The worst estimate was seed 27's `green_1`: 0.53 mm and 1.3°.

**Provenance.** The first held-out run came from the session that built the pipeline, after the third development run and before the branch's first commit. For this document both sets were run again on the final code, seeds 0-19 and then 20-119, with no change in between. Every per-seed field (success, score, estimates, errors, call count, criteria) is identical to the first runs; only the wall times differ.

At 640×480 instead of 1280×960 (seeds 0-19, also re-run on the final code with the same numbers as the first session): 20/20, localisation median 0.55 mm, p90 0.70 mm, max 0.79 mm; yaw median 0.20°, p90 0.83°, max 1.90°; 10.0 s (load 1.46).

**What 100/100 means.** A scripted agent with an exact camera model solves this task from pixels every time. So camera-mode `stack` is solvable from what the tools return. It is not evidence about how well an LLM does, and a 100% scripted rate says nothing about whether the task discriminates between models.

**Not comparable:** the scout's 20/20 localised, median 2.75 mm, p90 7.18 mm (seeds 0-9). It built its reference with `remove_object`, which camera mode now refuses, and used a different pipeline.

**Limits of this evidence.**

- One task (stack), one scripted agent, not an LLM.
- n = 20 development seeds and 100 held-out seeds.
- The renders are noise-free, come from the same renderer as the reference, and the camera model is exact. Sub-millimetre error here shows that camera mode can be solved from pixels and that the published camera model matches the renderer. It does not predict real-camera accuracy, or how an LLM will do.
- The hue table is the scene palette, so a new block colour needs a new entry.

## Limitations

- **Camera mode hides poses from benchtop's tool outputs only.**
  - The local viewer at `http://127.0.0.1:<port>/` still streams the full scene over its websocket; it is how the viewer draws. `get_state` and `open_viewer` return its URL.
  - Layouts are a deterministic function of the seed, and the code is open, so an agent that can run its own copy of benchtop can recover any layout.
  - To evaluate, give the agent benchtop's MCP tools and nothing else (no shell, browser or fetch), as the eval-harness package does.
- **Contamination is tracked per server process.** A state-mode run of the same seed in another process cannot be seen. Use a fresh process per episode, as the eval harness does, or seeds the agent has not seen.
- **Partial credit without motion is unchanged.** In state mode, `pick_place`'s partial score for distance from the zone (0.175 for the untouched block at seed 1) still comes from the starting layout. `success` is unaffected.
- **`examples/solve-stack.mjs` was checked on stack seeds 0-19 only** (20/20 after the retreat fix). Other seeds may hit other edge cases.
- **One process, many servers.** Creating about 40 servers with `createBenchtop()` in one Node process exhausted MuJoCo's 2 GB WASM heap, on `81ece71` and on this branch alike: `shutdown()` does not appear to release a server's MuJoCo memory. The cause was not investigated further. One long-lived server, as the CLI runs it, was not affected: the held-out run above made 200 scene resets in one server.

## Core baseline, after

The final code, re-run once at the end. The `81ece71` column was measured earlier in the same session on a `git archive` copy.

| Command | `81ece71` | this branch |
|---|---|---|
| `npm test` (build + every test file) | 6/6 pass, 2.43 s (load 0.59) | **11/11** pass: the 6 existing tests unchanged, plus the 5 new ones; 5.68 s (0.96) |
| `node examples/solve-stack.mjs --seed 3 --views` | success true, score 1, 17 calls, offset 0.82 mm; 4.36 s with Chrome cold, then 1.77 s (2.13) | the same 17 call lines and the same `check_task` JSON apart from `"observe": "state"`; 4.38 s cold, then 1.85 s (1.04) |
| solve-stack seeds 0-19, `seeds.mjs`, interleaved runs | 18/20; 2.74, 3.41, 3.15 s (0.72-0.84) | 20/20; 2.97, 3.17, 3.00 s (0.72-1.09) |

An earlier single branch run of seeds 0-19 took 7.05 s at load 3.43. The interleaved runs above show no slowdown; the gap was machine load. The longer `npm test` comes from the 5 new tests: the camera-mode test alone takes 2.0-2.5 s.
