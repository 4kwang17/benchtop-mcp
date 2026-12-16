# benchtop-mcp

Give your AI agent a robot arm on your desk: an MCP server with MuJoCo physics inside Node, seeded pick, stack and sort tasks, a camera-only mode, scores re-checked by replay, and a live viewer tab. No Python, ROS or GPU.

![claude-haiku-5-5 stacks blue_1 on orange_1 from camera images only; the lab notebook on the left logs each MCP tool call, including one refused move it recovers from](docs/demo.gif)

*A real claude-haiku-5-5 episode (Claude Code 2.1.349, 2026-12-17): stack, seed 0, camera mode, replayed from its [run file](results/2026-12-17-claude-haiku-5-5-camera/runs/stack-s0.json). 18 tool calls; No. 11 is refused as `unreachable` and the agent recovers; `check_task`: success, 1.03 mm offset. [About this episode](#the-episode-in-the-gif).*

```sh
npx -y github:4kwang17/benchtop-mcp setup --install
```

That one line self-tests the server and prints ready-to-paste configs for Claude Code, Claude Desktop, Cursor and VS Code ([Quickstart](#quickstart)).

| What claude-haiku-5-5 saw: `overhead` (after `set_joints park`) | `front` | `wrist` (holding blue_1 over orange_1) |
|---|---|---|
| ![raw overhead camera image](docs/camera-overhead.png) | ![raw front camera image](docs/camera-front.png) | ![raw wrist camera image](docs/camera-wrist.png) |

### The episode in the GIF

The prompt told the agent to make this first call:

```json
{"name": "start_task", "arguments": {"task_id": "stack", "seed": 0, "observe": "camera"}}
```

It then chose 17 more calls on its own, using only the raw camera images above to find the blocks. It was chosen as the lowest successful stack seed of the camera row below (stack seeds 0, 1, 3 and 4 succeeded, seed 2 failed; 16 of the row's 20 episodes succeeded). The GIF replays the recorded calls in front of the viewer (`npm run demo:record`), and all 18 results match the recording. The block labels and coordinates in the GIF are the viewer's overlay for you, the spectator; the agent never received them.

## Measured results

Every score below comes from replaying the episode's recorded tool calls in a fresh server, never from what the agent reported. The first three rows ran on 2026-12-17 at commit `a4a15ac`, Node 26.15.0, MuJoCo WASM 4.1.0. The pixels-only row ran the same day on the honest-tasks branch, with the same physics ([honest-tasks.md](docs/features/honest-tasks.md)). The Claude rows used Claude Code 2.1.349 under the subscription login, with no API key. Per-episode tables and run files are in [`results/`](results/).

| Agent | `observe` | Episodes | Success | Wilson 95% CI | Mean score | Camera views per episode |
|---|---|---|---|---|---|---|
| scripted reference policies (`eval --agent scripted`) | state | 44: stack seeds 0-19, the other three tasks seeds 0-7 | 44/44 | 92-100% | 1.00 | 0 |
| claude-haiku-5-5 ([scorecard](results/2026-12-17-claude-haiku-5-5-state/scorecard.md)) | state | 20: 4 tasks × seeds 0-4 | 20/20 | 84-100% | 1.00 | 0.05 (19 of 20 looked at no image) |
| claude-haiku-5-5 ([scorecard](results/2026-12-17-claude-haiku-5-5-camera/scorecard.md)) | camera | 20: 4 tasks × seeds 0-4 | **16/20** | **58-92%** | 0.94 | 6.05 (every episode looked) |
| pixels-only scripted stacker ([`examples/solve-stack-vision.mjs`](examples/solve-stack-vision.mjs)) | camera | stack, held-out seeds 20-119 | 100/100 | 96.3-100% | - | localisation error: median 0.21 mm, max 0.53 mm |

What these numbers support, in plain words:

- **State mode is saturated.** `start_task` and `get_state` hand out exact poses, so the state row measures whether the agent can follow coordinates, not whether it can see.
- **Camera mode is harder for this model, but not yet proven to rank models.** All 4 failures were camera-mode episodes:
  - stack seed 2: the top block landed on its side;
  - sort_by_colour seeds 2, 3 and 4: one red block left unsorted in each.
- **The evidence is thin.** The camera row's 95% interval reaches past 90%, so 20 episodes cannot rule out saturation. State 20/20 against camera 16/20 gives Fisher's exact test two-sided p = 0.106. Only one model was run, once per seed.
- **Not a ranking benchmark yet.** benchtop is a sandbox with honest scores and a harness to measure agents. pick_place and wall_transfer were 5/5 even in camera mode. All of the signal so far comes from sort_by_colour (2/5) and stack (4/5).
- **Cost:** the 40 Claude episodes cost $0.376 at list price, run on the subscription.

Method, isolation checks and the cross-Node replay study: [docs/features/eval-harness.md](docs/features/eval-harness.md).

## Why this exists

If you want an LLM agent to move a physical-ish arm today, the existing options each make you pay something first:

- a ROS install and a robot or simulator ([ros-mcp-server](https://github.com/robotmcp/ros-mcp-server));
- real hardware ([robot_MCP](https://github.com/IliaLarchenko/robot_MCP));
- a Python MuJoCo stack ([mujoco-mcp-server](https://github.com/Rongxuan-Zhou/mujoco-mcp-server) and others);
- a GPU simulator ([inspect-robots](https://github.com/robocurve/inspect-robots) with Isaac Lab).

benchtop is the small end of that range: one npm package, physics in-process, and tasks with rule-based scores. It records every call so an episode can be re-scored later on the same Node version.

| Project (stars on 2026-12-17, `gh api`) | What it is | How benchtop differs |
|---|---|---|
| [robotmcp/ros-mcp-server](https://github.com/robotmcp/ros-mcp-server) (1566) | MCP bridge to ROS robots | needs ROS + rosbridge and a robot or simulator; no built-in physics, tasks or scores |
| [robocurve/inspect-robots](https://github.com/robocurve/inspect-robots) (806) | robot eval framework | not MCP; its LLM policy calls a model API with your own key (Anthropic or OpenAI-compatible); sims are Isaac Lab (GPU) or a 2-D mock task |
| [zalo/mujoco_wasm](https://github.com/zalo/mujoco_wasm) (500) | MuJoCo in the browser | demos, no agent interface or tasks |
| [EmbodiedBench](https://github.com/EmbodiedBench/EmbodiedBench) (370) | vision manipulation benchmark for MLLMs | conda + CoppeliaSim; not an MCP server |
| [IliaLarchenko/robot_MCP](https://github.com/IliaLarchenko/robot_MCP) (92) | MCP control of a real SO-ARM100 | needs the hardware; no simulator |
| [Rongxuan-Zhou/mujoco-mcp-server](https://github.com/Rongxuan-Zhou/mujoco-mcp-server) (16), [agent-next/mujoco-agent](https://github.com/agent-next/mujoco-agent) (10), [sandraschi/mujoco-mcp](https://github.com/sandraschi/mujoco-mcp) (3), [LeonardoMontella/anybot](https://github.com/LeonardoMontella/anybot) (2) | MuJoCo MCP servers | Python; no seeded, scored task suite |
| [vals-ai/robo-bench-public](https://github.com/vals-ai/robo-bench-public) (0) | camera-only robot benchmark with a Claude Code harness and re-simulation (`rbench verify`) | it already does camera-only control and re-simulated scoring, so benchtop does not claim those as new. It is Python with 180 s real-time episodes, has no licence and asks not to be redistributed |

What benchtop claims is the combination: MIT, one npm package with no Python, ROS or GPU, MCP-native, replay-scored, and deterministic on one Node major with the pinned MuJoCo build. It does not claim to be first or more capable.

## Quickstart

You need Node.js 20.19 or newer. Camera images also need a viewer tab or a Chrome/Chromium on the machine (see [Browsers](#browsers)).

### Recommended: `setup`

```sh
npx -y github:4kwang17/benchtop-mcp setup --install
```

This copies the package into a versioned data directory (about 70 MB of npm dependencies), runs a self-test, and prints configs that start `node` by absolute path. The self-test is an MCP `initialize`, a task, the tool and prompt lists, and one headless camera render. Your client then needs no `npx`, git or network at startup. `setup` writes no client config unless you pass `--write claude-desktop`, `--write cursor` or `--write vscode`, and it backs the file up first.

On Linux the data directory is `~/.local/share/benchtop-mcp`. Measured on Linux (details in [docs/features/first-start.md](docs/features/first-start.md)):

- the printed command answers `--version` in 18-21 ms on an idle machine (about 30 ms under heavy load);
- the printed Claude Desktop entry, launched with `PATH=/usr/bin:/bin`, ran `initialize` in 122 ms (idle) and solved stack seed 1.

**Claude Code.** `setup` prints a line like this; run it once:

```sh
claude mcp add --scope user benchtop -- /home/you/.nvm/versions/node/v26.15.0/bin/node /home/you/.local/share/benchtop-mcp/0.2.0/node_modules/benchtop-mcp/dist/cli.js --open
```

**Claude Desktop** (`claude_desktop_config.json`), **Cursor** (`~/.cursor/mcp.json`): the same `mcpServers` entry, with the absolute paths `setup` printed:

```json
{
  "mcpServers": {
    "benchtop": {
      "command": "/home/you/.nvm/versions/node/v26.15.0/bin/node",
      "args": ["/home/you/.local/share/benchtop-mcp/0.2.0/node_modules/benchtop-mcp/dist/cli.js", "--open"]
    }
  }
}
```

The 0.1.0 README told Desktop users to use `"command": "npx"`. Under a GUI-like `PATH` with Node from nvm, that config failed with `spawn npx ENOENT`; the absolute-path config does not depend on `PATH` at all. Claude Desktop, Cursor and VS Code themselves were not run: their configs follow each client's documented format.

### Quick: straight from npx

```sh
claude mcp add benchtop -- npx -y github:4kwang17/benchtop-mcp --open
```

This works, but the first start clones the repository and installs the dependencies. On a shared machine (load 6-9), measured cold starts were 22.5, 50.9 and 39.9 s, and two of those are over Claude Code's default 30 s MCP startup timeout. Warm starts took 3.5 to 27 s, because `npx github:` resolves the repository over the network on every start. Run `npx -y github:4kwang17/benchtop-mcp --version` once in a terminal first, or use `setup`. The package is not on npm.

### `--open`

`--open` opens the viewer in your browser (Chrome preferred) at the first benchtop tool call. Sessions that never use benchtop, and `claude mcp list` health checks, open no tab. `--open=start` opens it when the server starts. Leave both out to run headless; the `open_viewer` tool can open it later.

### Without an LLM

```sh
git clone https://github.com/4kwang17/benchtop-mcp && cd benchtop-mcp && npm install
node examples/solve-stack.mjs --seed 3 --views                     # scripted agent, headless: 17 calls, about 1.8 s when idle
node examples/solve-stack.mjs --server "node dist/cli.js --open"   # the same, while you watch
node examples/solve-stack-vision.mjs --seeds 0-19                  # pixels-only agent in camera mode
```

## Try these prompts

The server also offers two MCP prompts: `try_task {task_id, seed}` and `tour`.

**1. A perception episode** (the prompt `benchtop-mcp eval` uses, abridged):

> Call start_task once with exactly these arguments: {"task_id":"stack","seed":0,"observe":"camera"}. Complete the task using the arm, gripper and observation tools. Do not call reset_scene, spawn_object, remove_object or start_task again. When you think the task is done, call check_task, then stop.

The real result is the GIF above. Its final `check_task`, from the recorded run:

```json
{"task": "stack", "seed": 0, "success": true, "score": 1,
 "criteria": [
  {"name": "aligned", "pass": true, "detail": "horizontal offset 1.034 mm (limit 9 mm)"},
  {"name": "resting_on_base", "pass": true, "detail": "height above base 29.991 mm (expected 30 mm)"},
  {"name": "base_on_plate", "pass": true, "detail": "base block z=0.015"},
  {"name": "upright", "pass": true, "detail": "top block tilt 0.011 deg"},
  {"name": "released", "pass": true, "detail": "gripper is not holding a task object"},
  {"name": "clean_episode", "pass": true, "detail": "first start_task(stack, seed 0) in this server"}],
 "metrics": {"sim_time_s": 11.546, "tool_calls": 17, "collisions": 0, "drops": 0, "observe": "camera", "contaminated": false}}
```

(`metrics.tool_calls` counts the calls before `check_task`.)

**2. Errors that say how to recover.** Call No. 11 of that episode asked for a pose the arm cannot reach. The server answered:

```json
{"error": "unreachable",
 "message": "target (0.099, -0.125, 0.12) is unreachable with the gripper pointing down: too high: the gripper can point straight down only up to z~0.09 m (at r 0.13-0.2 m)",
 "closest_reachable": [0.099, -0.125, 0.09],
 "reach_by_height": [{"z": 0.01, "r_min": 0.06, "r_max": 0.27}, {"z": 0.03, "r_min": 0.06, "r_max": 0.27},
                     {"z": 0.05, "r_min": 0.08, "r_max": 0.25}, {"z": 0.07, "r_min": 0.09, "r_max": 0.24},
                     {"z": 0.09, "r_min": 0.13, "r_max": 0.2}],
 "base_yaw_range_deg": 110}
```

Haiku's next call went to z 0.08 and the episode carried on.

**3. Camera mode hides the answer.** After `start_task ... "observe": "camera"`, `get_state` lists objects without poses:

```json
"objects": [{"id": "blue_1", "shape": "box", "color": "blue", "size_m": [0.03, 0.03, 0.03], "held": false},
            {"id": "orange_1", "shape": "box", "color": "orange", "size_m": [0.03, 0.03, 0.03], "held": false}]
```

Instead, `start_task` returns each camera's pose, rotation matrix, `fovy` and pixel convention, so the agent can project pixels onto the plate. The pixels-only reference does exactly that:

![overhead frame with the pixels the vision script rejected dimmed and its block-top estimates in white](docs/features/honest-tasks-vision-seed3.png)

*`node examples/solve-stack-vision.mjs --seeds 3 --overlay seed3.png`: both estimates are within 0.25 mm of the true centres.*

**4. Scores need the arm.** Deleting the task block and respawning it in the goal zone used to score 1 in 0.1.0. During a task it is now refused:

```json
{"error": "task_active", "message": "task \"stack\" is running, so objects cannot be added or removed (the score must come from arm actions); call reset_scene to leave the task"}
```

**5. Measure your own agent:**

```sh
benchtop-mcp eval --agent claude --model claude-haiku-5-5 --observe camera --seeds 0-4 --max-budget-usd 0.5
benchtop-mcp replay results/<dir>/runs/stack-s0.json --verify
```

With a clone, run these as `node dist/cli.js eval ...` (the committed `results/` are in the clone, not in the npm package). `eval` drives your installed Claude Code (`claude -p`) under its existing login, and removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from its environment. It writes `results.jsonl`, a `scorecard.md` with Wilson intervals, and one `benchtop-run/1` file per episode. An episode is void if it:

- edits the scene;
- changes the task, seed or observe mode;
- calls `start_task` twice.

`--agent scripted` runs the reference policies and needs no model.

## Tools

| Tool | What it does |
|---|---|
| `open_viewer` | Opens the live viewer in the user's browser (Chrome preferred) and returns its URL. |
| `reset_scene` | Clears objects, fixtures and the task, sends the arm home and resets time to 0. Optional `seed`. |
| `spawn_object` | Places a `box`, `cylinder` or `sphere` (10 to 80 mm) with a colour and pose. With no x/y, the seeded RNG picks a free reachable spot. Refuses spots off the bench, overlapping another object or inside the robot base. Returns `task_active` while a task runs. |
| `remove_object` | Deletes an object by id. Returns `task_active` while a task runs. |
| `get_state` | Joint angles and limits, grasp-point pose, gripper opening and held object, plus fixtures, contacts with forces, the task and the viewer URL. Object poses, what each object rests on, and the zone or bin containing it are included in `state` mode only. |
| `move_arm_to` | Inverse kinematics to (x, y, z) with the gripper pointing down and a jaw yaw. Straight-line path when possible, else joint interpolation. Errors: `unreachable` (with `closest_reachable` and the reach table), `below_bench`, `collision`, `episode_over`. |
| `set_joints` | Absolute joint angles in degrees, or `preset: "home"` / `"park"` (`park` folds the arm behind the base, out of the overhead view). |
| `gripper` | `open` (with a width up to 0.095 m) or `close`. Reports `holding` when an object is gripped between both jaws, and reports releases. |
| `wait` | Advances simulated time (up to 10 s). |
| `get_camera_view` | PNG from the `overhead`, `front` or `wrist` camera, returned as MCP image content and saved to disk. `annotate` overlays ids, a 50 mm scale bar and axes (forced off in camera mode). |
| `list_tasks` | The four tasks with their goals. |
| `start_task` | `{task_id, seed, observe: "state" \| "camera"}`. Resets to the seeded layout. In camera mode it returns the camera models instead of object poses. |
| `check_task` | Scores the task's own objects: per-criterion pass and measured value, plus metrics (sim time, tool calls, collisions, drops, `observe`). In camera mode the first call ends the episode. |

**Frame.** Distances are in metres. The origin is on the plate surface at the arm's base-rotation axis: +X points straight ahead of the arm, +Y to its left, +Z up. The grasp point is the centre between the jaws, 12 mm above the fingertips. One jaw is fixed and one swings, so the grasp point is the centre of the *current* opening. Open the gripper, then move.

**Reach with the gripper pointing down** (from the IK solver on the model's joint limits):

| grasp-point height z | 0.01-0.03 m | 0.05 m | 0.07 m | 0.09 m |
|---|---|---|---|---|
| distance from the base axis | 0.06-0.27 m | 0.08-0.25 m | 0.09-0.24 m | 0.13-0.20 m |

Base rotation covers ±110°. Above about z = 0.10 the wrist-pitch limit stops the gripper from pointing straight down.

## Tasks

| id | Goal | Success when |
|---|---|---|
| `pick_place` | Move one block into a 70 mm painted zone | the block centre is inside the zone, the block is on the plate, and the gripper has released it |
| `stack` | Put one 30 mm cube on another | centres within 9 mm, the height matches, the top block is upright, and the gripper has released it |
| `sort_by_colour` | Put 2 red and 2 blue blocks into matching trays | every block is in its tray (score = blocks sorted / 4) |
| `wall_transfer` | Carry a block over a 35 mm wall into a zone | the block is in the zone and no collision was recorded |

**Observation modes.** `observe: "state"` (the default) reports every pose. `observe: "camera"` is a perception test:

- object entries carry only id, shape, colour, size and `held`;
- collision errors omit the contact point;
- `get_camera_view` returns raw pixels;
- the first `check_task` ends the episode;
- a camera episode that re-uses a task and seed already started in the same server process is marked `contaminated` and scores 0.

Fixture poses (zones, bins, walls) and the arm's own pose stay visible in both modes. Full rules and their mutation-tested regression test: [docs/features/honest-tasks.md](docs/features/honest-tasks.md).

## How it works

```
MCP client (Claude, scripts)          your browser tab (optional)
        | stdio (JSON-RPC)                   ^  WebSocket: frames 30 Hz, call log, render requests
        v                                    |
benchtop-mcp (Node) --- HTTP + WS on 127.0.0.1:7420 --- viewer/ (Three.js, no build step)
  |- MuJoCo WASM world (authoritative)                  `-- or a hidden headless Chromium page
  |- DLS inverse kinematics (MuJoCo Jacobians)              for get_camera_view
  `- tasks, scoring, collision monitor
```

- **MuJoCo WASM.** The physics is Google DeepMind's official [`@mujoco/mujoco`](https://github.com/google-deepmind/mujoco/tree/main/wasm) build (Apache-2.0, 4.1.0 here). It compiles the Menagerie arm from an in-memory file system and exposes `mj_jacSite`, contacts and contact forces. That gives a vetted arm model, MuJoCo's contact model for grasping, and exact Jacobians for IK. Upstream still labels the JavaScript bindings as work in progress.
- **The SO-ARM100.** It is desk-sized, which suits a benchtop, and its Menagerie package is about 3 MB of STL. The Franka Panda package is about 33 MB.
- **Collisions.** During a motion, the arm stops if it touches the bench, a fixture, or a block it is not holding, or if the held block touches a wall. The tool returns a `collision` error naming the link and the object.
- **Turn-based time.** Physics advances only inside tool calls. While a viewer tab is connected, motions play at wall-clock speed (`BENCHTOP_SPEED` sets the factor); with no tab they run as fast as the CPU allows. The pacing only sleeps, so it should not change results, but no byte comparison of the two was recorded.
- **Determinism.** The same seed and the same calls give the same result on the same Node.js major and the same MuJoCo build. Across Node versions they can differ. Of 84 run files recorded on Node 26.15.0, 42 diverge at some call when replayed on Node 20.19.6, and 2 of them (long, contact-heavy camera episodes) end with a different success. The likely cause is `Math.pow`; see [Limitations](#limitations). MuJoCo builds differ more: with `@mujoco/mujoco` 4.2.0 (published 2026-12-16), 39 of the 84 diverge and 3 Haiku sort episodes change outcome. So `package.json` pins `@mujoco/mujoco` to exactly 4.1.0, the version every committed run was recorded with, and `replay` prints a note when the versions differ.

## Browsers

The viewer works in any recent desktop browser with WebGL 2. When no viewer tab is open, `get_camera_view` starts a hidden page with [`playwright-core`](https://playwright.dev). It looks for a browser in this order:

1. `BENCHTOP_BROWSER`, the path to a Chrome or Chromium executable;
2. a Chromium installed by Playwright. If you have none, run once:
   ```sh
   npx playwright install chromium
   ```
3. a system Google Chrome, Chromium or Edge.

On Linux it tries GPU rendering first (ANGLE on EGL, then Vulkan) and falls back to SwiftShader. `BENCHTOP_GL=gpu` or `BENCHTOP_GL=swiftshader` forces a backend. State-mode tasks need no browser at all.

## Configuration

| flag / env | default | meaning |
|---|---|---|
| `--open`, `BENCHTOP_OPEN=1` | off | open the viewer at the first benchtop tool call |
| `--open=start`, `BENCHTOP_OPEN=start` | off | open the viewer when the server starts |
| `--no-open` | | never open it (overrides `BENCHTOP_OPEN`) |
| `--port N`, `BENCHTOP_PORT` | 7420 | first viewer port to try; the next free port is used if it is taken |
| `--out DIR`, `BENCHTOP_OUT` | `<tmp>/benchtop-mcp` | where camera PNGs are saved |
| `BENCHTOP_SPEED` | 1 | real-time factor while a viewer is connected |
| `BENCHTOP_BROWSER`, `BENCHTOP_GL` | auto | headless renderer choice (see above) |

Subcommands: `benchtop-mcp setup`, `benchtop-mcp eval` and `benchtop-mcp replay`. Each takes `--help`. The viewer listens on 127.0.0.1 only, and its WebSocket rejects connections from pages on other origins.

## FAQ

**Does it call an LLM or any paid API?** The server does not. The model in your MCP client does all the thinking. Only `benchtop-mcp eval --agent claude` starts a model, and it does so through your own Claude Code CLI and its existing login.

**Is this a benchmark?** Not one that ranks models yet; see [Measured results](#measured-results). State mode saturates. Camera mode is harder, but one model on 20 episodes cannot show that it separates models. Run `eval` on your own models and seeds, and the scorecard gives Wilson intervals so you can judge.

**Can I trust a score an agent reports?** Trust the replayed one. `eval` re-simulates every recorded call in a fresh server and scores that. `replay --verify` checks each call's result hash against the recording on the same Node major.

**Does it need a GPU?** No. Physics runs on the CPU in WebAssembly. Camera renders use the GPU when Chrome can, else SwiftShader on the CPU. The CI workflow runs the tests with SwiftShader; that passed locally on Node 22.24 and 24.24, and the first GitHub run happens after the next push.

**Will it control my real SO-ARM100?** No. The joint limits are Menagerie's approximations and no sim-to-real work has been done.

**Can I add my own task?** Tasks live in `src/sim/tasks.ts`: a seeded `setup` and a `check` that reads the simulation state. See [CONTRIBUTING.md](CONTRIBUTING.md). A task-file loader is not built yet.

## Limitations

- **Small workspace, top-down grasps only.** The SO-ARM100 has 5 DoF, so `move_arm_to` always points the gripper straight down. Use `set_joints` for anything else.
- **Not real time.** Time stops between calls. Nothing moves while the agent is "thinking", which helps reproducibility, but it is not a real-time control test.
- **Thin agent evidence.** One model (claude-haiku-5-5), 5 seeds per task, one sample per seed. Model-to-model discrimination is unmeasured.
- **Replays are exact only on the recording Node major** (and MuJoCo build, which is pinned). A tested patch that replaces `t ** n` in the motion profile with multiplications makes all 84 committed run files exact across Node 20 and 26. It also shifts the physics slightly, so every committed run would need recording again. That waits for a maintainer decision.
- **Misleading sort detail.** When a `sort_by_colour` block rests on the wall of its own bin, its criterion detail reads `in bin_red (wrong bin)`. Pass/fail and score are correct. The wording fix waits for the same re-recording.
- **Annotations have no depth test.** In state mode with `annotate: true` (the default there), a label can be drawn over an arm part that hides the object. Camera-mode images never carry labels.
- **Camera images need a browser.** You need the viewer tab or a Chromium-based browser for the headless page; the first headless render takes a few seconds to start the browser.
- **One world per server process.** Tool calls run one at a time. Creating about 40 servers inside one Node process exhausted MuJoCo's WASM heap, so in-process harnesses should batch.
- **Platform coverage.** Tested on Linux only: Node 26.15 (everything), Node 22.24 and 24.24 (the test suite), Node 20.19.6 (replays). macOS and Windows code paths are written but untested; so are Claude Desktop, Cursor and VS Code as clients.

## Development

```sh
npm install
npm test                 # tsc -> dist/, then 18 tests (rule and regression tests, one stdio end-to-end test); Node >= 22.18
npm run demo:record      # re-render docs/demo.gif and docs/camera-*.png from the Haiku run file
npm run release:pack     # npm tarball, .mcpb bundle and server.json under release/ (gitignored); publishes nothing
node src/cli.ts --open   # run from source (Node >= 22.18 strips types natively)
```

`dist/` is committed so `npx github:...` needs no build step, and CI checks it matches `src/`. The MCP Registry `server.json` is generated by `release:pack` rather than committed, because it pins the `.mcpb` file's SHA-256, and that changes with every build. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## License and credits

- Code: MIT, © 2026 Kwanghee Choi ([LICENSE](LICENSE)).
- Arm model: [MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie) `trs_so_arm100` (Apache-2.0), derived by the Menagerie authors from [The Robot Studio's SO-ARM100](https://github.com/TheRobotStudio/SO-ARM100). It is redistributed unmodified in `assets/so_arm100/` with its LICENSE; the in-memory edits benchtop makes are listed in [assets/so_arm100/NOTICE.md](assets/so_arm100/NOTICE.md).
- Runtime dependencies come from npm and are not vendored: `@mujoco/mujoco` (Apache-2.0), three.js (MIT), the MCP TypeScript SDK (MIT), ws (MIT), zod (MIT) and playwright-core (Apache-2.0). Any browser you install is under its own licence.
- The repository bundles no fonts, textures or sounds. Surfaces are generated procedurally and text uses your system fonts. Everything in `docs/` was produced by this repository.
- `results/` contains tool-call records and scores from Claude Code + claude-haiku-5-5 episodes. They hold no transcripts and no model output beyond the tool arguments. See [NOTICE](NOTICE).

---

## 한국어

**benchtop-mcp**는 AI 에이전트에게 책상 위 로봇 팔을 주는 MCP 서버입니다. MuJoCo(공식 WebAssembly 빌드)가 Node 프로세스 안에서 물리를 계산하고, 에이전트는 `move_arm_to`, `gripper`, `get_camera_view` 같은 도구로 SO-ARM100 탁상형 팔을 움직여 블록을 집고, 쌓고, 분류합니다. Python, ROS, GPU가 필요 없고, 브라우저 탭에서 과정을 실시간으로 볼 수 있습니다.

- 설치: `npx -y github:4kwang17/benchtop-mcp setup --install`. 자가 테스트를 한 뒤 절대 경로로 node를 실행하는 Claude Code / Claude Desktop / Cursor / VS Code 설정을 출력합니다. `claude mcp add benchtop -- npx -y github:4kwang17/benchtop-mcp --open`도 되지만, 첫 실행은 저장소를 받고 의존성을 설치하느라 22-51초가 걸렸습니다(Claude Code 기본 시작 제한 30초).
- 과제: `pick_place`, `stack`, `sort_by_colour`, `wall_transfer`. `observe: "camera"`로 시작하면 물체 좌표를 숨기고 카메라 이미지만으로 풀게 합니다.
- 점수는 에이전트가 보고한 값이 아니라, 기록된 호출을 새 서버에서 재생해 다시 계산한 값입니다. 과제 중 `spawn_object`/`remove_object`는 `task_active`로 거부됩니다(0.1.0에서는 이걸로 팔을 움직이지 않고 만점을 받을 수 있었습니다).
- 측정 결과(2026-12-17, Claude Code 2.1.349): claude-haiku-5-5는 state 모드 20/20(95% CI 84-100%), camera 모드 16/20(58-92%)이었습니다. state 모드는 포화 상태이고, camera 모드도 에피소드 20개로는 모델을 구분한다고 말할 수 없습니다. 모델 순위를 매기는 벤치마크라고 주장하지 않습니다.
- 같은 시드와 같은 호출은 **같은 Node.js 메이저 버전과 같은 MuJoCo 빌드에서** 같은 결과를 냅니다. Node 20과 26 사이에서는 기록 84개 중 42개가 어딘가에서 달라졌습니다. MuJoCo 4.2.0에서는 39개가 달라지고 3개의 결과가 바뀌었기 때문에 `@mujoco/mujoco`를 4.1.0으로 고정했습니다.
- 카메라 이미지는 뷰어 탭이나 Chrome/Chromium이 필요합니다(`npx playwright install chromium`).
- 서버 안에서 LLM이나 유료 API를 호출하지 않습니다. 코드는 MIT, 팔 모델은 MuJoCo Menagerie의 Apache-2.0 자산입니다.

## 日本語

**benchtop-mcp** は、AI エージェントに机上のロボットアームを与える MCP サーバーです。MuJoCo(公式 WebAssembly 版)が Node プロセス内で物理演算を行います。エージェントは `move_arm_to`・`gripper`・`get_camera_view` などのツールで卓上アーム SO-ARM100 を操作し、ブロックをつかむ、積む、仕分けるといった作業をします。Python・ROS・GPU は不要で、様子はブラウザのタブでリアルタイムに見られます。

- 導入: `npx -y github:4kwang17/benchtop-mcp setup --install`。セルフテストのあと、node を絶対パスで起動する Claude Code / Claude Desktop / Cursor / VS Code 用の設定を表示します。`claude mcp add benchtop -- npx -y github:4kwang17/benchtop-mcp --open` でも動きますが、初回はリポジトリの取得と依存関係のインストールで 22-51 秒かかりました(Claude Code の既定の起動タイムアウトは 30 秒)。
- タスク: `pick_place`・`stack`・`sort_by_colour`・`wall_transfer`。`observe: "camera"` で始めると物体の座標を隠し、カメラ画像だけで解かせます。
- スコアはエージェントの自己申告ではなく、記録された呼び出しを新しいサーバーで再生して計算し直した値です。タスク中の `spawn_object`/`remove_object` は `task_active` で拒否されます(0.1.0 ではこれでアームを動かさずに満点が取れました)。
- 計測結果(2026-12-17、Claude Code 2.1.349): claude-haiku-5-5 は state モードで 20/20(95% CI 84-100%)、camera モードで 16/20(58-92%)。state モードは飽和しており、camera モードも 20 エピソードではモデルを区別できるとは言えません。モデルを順位付けるベンチマークだとは主張しません。
- 同じシードと同じ呼び出しは、**同じ Node.js メジャーバージョンと同じ MuJoCo ビルドでは**同じ結果になります。Node 20 と 26 の間では、記録 84 件のうち 42 件がどこかで食い違いました。MuJoCo 4.2.0 では 39 件が食い違い 3 件の成否が変わったため、`@mujoco/mujoco` を 4.1.0 に固定しています。
- カメラ画像にはビューアのタブか Chrome/Chromium が必要です(`npx playwright install chromium`)。
- サーバー内で LLM や有料 API は呼びません。コードは MIT、アームのモデルは MuJoCo Menagerie の Apache-2.0 アセットです。
