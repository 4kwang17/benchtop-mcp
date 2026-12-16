# benchtop-mcp

A robot-arm sandbox for AI agents that runs from one `npx` line. MuJoCo physics runs headless inside an MCP server. Your agent picks, places, stacks and sorts blocks with an SO-ARM100 desk arm through tools, and you can watch it live in a browser tab.

![An MCP client stacks yellow_1 on blue_1 while the viewer logs each tool call in the lab notebook](docs/demo.gif)

The GIF is a real run, recorded by `node scripts/record-demo.mjs`. That script runs [`examples/solve-stack.mjs`](examples/solve-stack.mjs), a scripted MCP client (no LLM involved), against the built server over stdio. The agent makes 17 tool calls, starting with

```json
{"name": "start_task", "arguments": {"task_id": "stack", "seed": 3}}
```

and ending with `check_task`, which returns `success: true, score: 1`. A longer, sharper copy is in [docs/demo.mp4](docs/demo.mp4). The camera images below were returned by `get_camera_view` during that run as MCP image content:

| `get_camera_view {"camera":"overhead"}` | `get_camera_view {"camera":"wrist"}` (holding `yellow_1`) |
|---|---|
| ![overhead camera](docs/camera-overhead.png) | ![wrist camera](docs/camera-wrist.png) |

## What it does

- **Authoritative physics in the MCP process.** The official MuJoCo WebAssembly build steps the world inside Node, so it works with no browser open. Time only advances during tool calls, which makes every run deterministic for a given seed and sequence of calls.
- **A real arm model.** The arm is the SO-ARM100 (5-DoF plus a jaw gripper) from MuJoCo Menagerie, under Apache-2.0. Grasps are physical: the jaws squeeze, friction holds the block, and blocks can slip or get knocked over.
- **Tools written for an LLM caller.** Each tool takes metric coordinates and degrees and returns JSON. Errors say what went wrong and how to recover. An `unreachable` error, for example, names the reason (too far, too close, too high) and gives the closest reachable point and the reach-by-height table.
- **A live viewer.** A Three.js page on `127.0.0.1` mirrors the simulation at 30 fps. It shows a granite surface plate on an oak bench under a work lamp, with drafting-style callouts and a lab notebook that records every MCP call as it happens.
- **Camera images.** `get_camera_view` renders the overhead, front and wrist cameras and returns PNGs as MCP image content. The open viewer tab renders them, or, if no tab is open, a hidden headless Chromium page does.
- **Benchmark tasks with seeded layouts and rule-based scores:** `pick_place`, `stack`, `sort_by_colour` and `wall_transfer`. Scoring reports each criterion with a measured value (for example "horizontal offset 0.9 mm (limit 9 mm)"), plus metrics: sim time, tool calls, collisions and drops.

No LLM runs inside the server and there are no API calls: the model in your MCP client does all the thinking.

## Quickstart

You need Node.js 20.19 or newer. For camera images, you also need either an open viewer tab or a Chromium-based browser on the machine (see [Browsers](#browsers)).

**Claude Code**

```sh
claude mcp add benchtop -- npx -y github:4kwang17/benchtop-mcp --open
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "benchtop": {
      "command": "npx",
      "args": ["-y", "github:4kwang17/benchtop-mcp", "--open"]
    }
  }
}
```

`--open` opens the viewer in your browser (Chrome preferred) when the server starts. Leave it out to run headless; the `open_viewer` tool can open the viewer later. The first `npx` run installs about 80 MB of npm packages (MuJoCo WASM, three.js, playwright-core). It downloads no browser. On a slow connection that first start can outlast your client's startup timeout; running `npx -y github:4kwang17/benchtop-mcp --version` once in a terminal pre-installs it.

Then ask your agent, for example:

> Use benchtop: start the stack task with seed 3, look at the overhead camera, stack the blocks, and confirm with check_task.

To run it without an LLM, clone the repo and run the scripted agent:

```sh
npm install && npm run build
node examples/solve-stack.mjs --seed 3 --views                 # headless
node examples/solve-stack.mjs --server "node dist/cli.js --open" # watch it live
```

## Tools

| Tool | What it does |
|---|---|
| `open_viewer` | Opens the live viewer in the user's browser (Chrome preferred) and returns its URL. |
| `reset_scene` | Clears the objects and fixtures, sends the arm home and resets time to 0. Takes an optional `seed`. |
| `spawn_object` | Places a `box`, `cylinder` or `sphere` (10 to 80 mm) with a colour and pose. With no x/y, the seeded RNG picks a free reachable spot. Refuses spots that are off the bench, overlapping another object, or inside the robot base. |
| `remove_object` | Deletes an object by id. |
| `get_state` | Joint angles and limits, grasp-point pose, gripper opening and the held object. For each object: pose, what it rests on, and which zone or bin contains it. Also fixtures, contact pairs with forces, the current task and the viewer URL. |
| `move_arm_to` | Inverse kinematics to (x, y, z) with the gripper pointing down and a jaw yaw. Uses a straight-line path when possible, otherwise joint interpolation. Errors: `unreachable`, `below_bench`, `collision`. |
| `set_joints` | Absolute joint angles in degrees, or `preset: "home"`. |
| `gripper` | `open` (with a width) or `close`. Reports `holding` when an object is gripped between both jaws, and reports releases. |
| `wait` | Advances simulated time (up to 10 s). |
| `get_camera_view` | PNG from the `overhead`, `front` or `wrist` camera, returned as MCP image content and saved to disk. `annotate` overlays ids, a 50 mm scale bar and axes. |
| `list_tasks`, `start_task`, `check_task` | Seeded benchmark tasks and their scoring. |

**Frame.** Distances are in metres. The origin is on the plate surface at the arm's base-rotation axis: +X points straight ahead of the arm, +Y to its left, +Z up. The grasp point is the centre between the jaws, 12 mm above the fingertips. Because one jaw is fixed and one swings, the grasp point is the centre of the *current* opening. Open the gripper, then move.

**Reach with the gripper pointing down.** These figures come from the IK solver on the model's joint limits:

| grasp-point height z | 0.01-0.03 m | 0.05 m | 0.07 m | 0.09 m |
|---|---|---|---|---|
| distance from the base axis | 0.06-0.27 m | 0.08-0.25 m | 0.09-0.24 m | 0.13-0.20 m |

Base rotation covers ±110°. Above about z = 0.10 the wrist-pitch limit stops the gripper from pointing straight down.

## Tasks

| id | Goal | Success when |
|---|---|---|
| `pick_place` | Move one block into a 70 mm painted zone | the block centre is inside the zone, the block is on the plate, and the gripper has released it |
| `stack` | Put one 30 mm cube on another | centres are within 9 mm, the height difference matches, the top block is upright, and the gripper has released it |
| `sort_by_colour` | Put 2 red and 2 blue blocks into matching trays | every block is in its tray (score = fraction sorted) |
| `wall_transfer` | Carry a block over a 35 mm wall into a zone | the block is in the zone and no collision was recorded |

A simple scripted top-down pick-and-place policy (the one in `examples/`, or the same logic called directly) solves every task. I checked it on: `stack` with seeds 0 to 12 over MCP, `pick_place` and `wall_transfer` with seeds 0 to 4, and `sort_by_colour` with seeds 0 to 7. That proves the tasks are solvable. It says nothing about how hard they are for an LLM.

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

- **Why MuJoCo WASM rather than Rapier.** Google DeepMind now publishes official JavaScript/TypeScript bindings as [`@mujoco/mujoco`](https://github.com/google-deepmind/mujoco/tree/main/wasm). It is Apache-2.0 and was at version 4.1.0 when this was built, with releases since 3.6. I checked that it loads in Node 26, compiles the Menagerie arm from an in-memory VFS, and exposes `mj_jacSite`, contacts and contact forces. That buys a vetted arm model, MuJoCo's contact model for grasping (elliptic friction cones, `impratio`), and exact Jacobians for IK. With Rapier I would have needed an original arm and hand-tuned grasp physics. Upstream still labels the bindings as work in progress.
- **Why the SO-ARM100.** It is a desk-sized arm, which suits a benchtop, and its Menagerie package is about 3 MB of STL. The Franka Panda package is about 33 MB, too large to ship in a repository.
- **Collisions.** During a motion, contact between the arm and the bench, a fixture, or a block it is not holding stops the arm. So does the held block touching a wall. The tool returns a `collision` error naming the link, the object and the contact point.
- **Pacing.** Physics advances only inside tool calls. While a viewer tab is connected, motions play at wall-clock speed so you can watch (`BENCHTOP_SPEED` changes the factor). With no tab open they run as fast as the CPU allows. The results are identical either way.

## Browsers

The viewer works in any recent desktop browser with WebGL 2. When no viewer tab is open, `get_camera_view` starts a hidden page with [`playwright-core`](https://playwright.dev). It looks for a browser in this order:

1. `BENCHTOP_BROWSER`, the path to a Chrome or Chromium executable
2. a Chromium already installed by Playwright. If you have none, run once:
   ```sh
   npx playwright install chromium
   ```
3. a system Google Chrome, Chromium or Edge

On Linux it tries GPU rendering first (ANGLE on EGL, then Vulkan) and falls back to SwiftShader. You can force a backend with `BENCHTOP_GL=gpu` or `BENCHTOP_GL=swiftshader`.

## Configuration

| flag / env | default | meaning |
|---|---|---|
| `--open`, `BENCHTOP_OPEN=1` | off | open the viewer at startup |
| `--port N`, `BENCHTOP_PORT` | 7420 | first viewer port to try; the next free port is used if it is taken |
| `--out DIR`, `BENCHTOP_OUT` | `<tmp>/benchtop-mcp` | where camera PNGs are saved |
| `BENCHTOP_SPEED` | 1 | real-time factor while a viewer is connected |
| `BENCHTOP_BROWSER`, `BENCHTOP_GL` | auto | headless renderer choice (see above) |

The viewer listens on 127.0.0.1 only, and its WebSocket rejects connections from pages on other origins.

## Development

```sh
npm install
npm run build            # tsc -> dist/ (dist is committed so `npx github:...` needs no build step)
npm test                 # build, then 5 rule tests + 1 stdio end-to-end test
npm run demo:record      # re-record docs/demo.gif, docs/demo.mp4 and docs/camera-*.png
npm run gen:ik           # regenerate assets/ik-seeds.json after changing the robot model
node src/cli.ts --open   # run from source (Node >= 23.6 strips types natively)
```

## Limitations

- **Top-down only.** The SO-ARM100 has 5 DoF, so `move_arm_to` always points the gripper straight down. The usable workspace is small (see the reach table). Use `set_joints` for anything else.
- **Turn-based time.** Time stops between calls. Nothing moves while the agent is "thinking", which is good for reproducibility but means this is not a real-time control benchmark.
- **Camera images need a browser.** You need either the viewer tab or a Chromium-based browser for the headless page. The first headless render takes a few seconds to start the browser.
- **One world per server process.** Tool calls are queued and run one at a time.
- **Small objects only.** Objects are limited to 10-80 mm, and grasps can fail on objects wider than the jaw opening (about 95 mm) or on spheres.
- **Platform coverage.** Tested on Linux with Node 26 and Node 20.19, Google Chrome 159 and Playwright's Chromium headless shell. The browser discovery paths for macOS and Windows are written but untested.
- **No real-robot claims.** The joint limits are Menagerie's approximations, and no sim-to-real work has been done.

## License and credits

- Code: MIT, © 2026 Kwanghee Choi ([LICENSE](LICENSE)).
- Arm model: [MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie) `trs_so_arm100` (Apache-2.0), derived by the Menagerie authors from [The Robot Studio's SO-ARM100](https://github.com/TheRobotStudio/SO-ARM100). It is redistributed unmodified in `assets/so_arm100/` with its LICENSE. The in-memory edits benchtop makes are listed in [assets/so_arm100/NOTICE.md](assets/so_arm100/NOTICE.md).
- Runtime dependencies come from npm and are not vendored: MuJoCo WASM bindings `@mujoco/mujoco` (Apache-2.0), three.js (MIT), MCP TypeScript SDK (MIT), ws (MIT), zod (MIT), playwright-core (Apache-2.0). Any browser you install is under its own license.
- The repository bundles no fonts, textures or sounds. Surfaces are generated procedurally, and text uses your system fonts. Everything in `docs/` was produced by this repository. See [NOTICE](NOTICE).

---

## 한국어

**benchtop-mcp**는 `npx` 한 줄로 실행되는 로봇 팔 샌드박스 MCP 서버입니다. MuJoCo(공식 WebAssembly 빌드)가 MCP 프로세스 안에서 헤드리스로 물리를 계산합니다. AI 에이전트는 `move_arm_to`, `gripper`, `get_camera_view` 같은 도구로 SO-ARM100 탁상형 팔을 움직여 블록을 집고, 쌓고, 분류합니다. 그동안 사용자는 브라우저 탭에서 그 과정을 실시간으로 지켜볼 수 있습니다. 뷰어는 작업등 아래의 정반(granite surface plate) 위에 도면식 주석을 그리고, 모든 MCP 호출을 실험 노트에 기록합니다.

- 설치: `claude mcp add benchtop -- npx -y github:4kwang17/benchtop-mcp --open`
- 좌표: 미터 단위입니다. 원점은 팔 회전축과 정반 표면이 만나는 점이고, +X는 팔 정면, +Y는 왼쪽, +Z는 위쪽입니다.
- 과제: `pick_place`, `stack`, `sort_by_colour`, `wall_transfer`. 같은 시드에 같은 호출을 하면 결과가 같고, `check_task`가 기준별 측정값과 점수를 돌려줍니다.
- 카메라 이미지를 받으려면 뷰어 탭이 열려 있거나, Chrome/Chromium이 설치되어 있어야 합니다(`npx playwright install chromium`).
- 서버 안에서 LLM이나 유료 API를 호출하지 않습니다. 판단은 MCP 클라이언트의 모델이 합니다.
- 코드는 MIT 라이선스이고, 팔 모델은 MuJoCo Menagerie의 Apache-2.0 자산입니다.

## 日本語

**benchtop-mcp** は、`npx` 一行で起動できるロボットアームのサンドボックス MCP サーバーです。MuJoCo(公式 WebAssembly 版)が MCP プロセス内でヘッドレスに物理演算を行います。AI エージェントは `move_arm_to`・`gripper`・`get_camera_view` などのツールで卓上アーム SO-ARM100 を操作し、ブロックをつかむ、積む、仕分けるといった作業をします。ユーザーはその様子をブラウザのタブでリアルタイムに見られます。ビューアは作業灯に照らされた石定盤の上に製図風の注記を描き、MCP 呼び出しをすべて実験ノートに記録します。

- 導入: `claude mcp add benchtop -- npx -y github:4kwang17/benchtop-mcp --open`
- 座標系: 単位はメートルです。原点はアームの旋回軸と定盤面の交点で、+X がアーム正面、+Y が左、+Z が上です。
- タスク: `pick_place`・`stack`・`sort_by_colour`・`wall_transfer`。同じシードで同じ呼び出しをすれば同じ結果になり、`check_task` が基準ごとの実測値とスコアを返します。
- カメラ画像を得るには、ビューアのタブを開いておくか、Chrome/Chromium をインストールしてください(`npx playwright install chromium`)。
- サーバー内で LLM や有料 API は呼びません。判断は MCP クライアント側のモデルが行います。
- コードは MIT ライセンス、アームのモデルは MuJoCo Menagerie の Apache-2.0 アセットです。
