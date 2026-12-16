# Changelog

## Unreleased (0.2.0)

Nothing in this section has been published as a release, a tag or an npm package yet.

### Breaking or behaviour changes

- **Scores from 0.1.0 runs that used `spawn_object` or `remove_object` during a task are invalid.** On 0.1.0, removing the task block and respawning it inside the zone made `check_task` report `success: true, score: 1` for `pick_place` and `wall_transfer` without moving the arm, and removing every block made `sort_by_colour` report success with `score: null`. `check_task` now scores only the objects `start_task` created; a missing or replaced task object fails its criteria.
- **`spawn_object` and `remove_object` return `task_active` while a task is running.** Call `reset_scene` to leave the task first.
- **`--open` is now lazy.** It opens the viewer at the first benchtop tool call, so sessions that never use benchtop (and `claude mcp list` health checks) open no tab. `--open=start` (or `BENCHTOP_OPEN=start`) keeps the 0.1.0 behaviour; `--no-open` overrides `BENCHTOP_OPEN`.
- `sort_by_colour` scores `sorted / 4` and never `null`. `pick_place` and `wall_transfer` partial scores are rounded to 3 decimals (a 0.1.0 run scored `0.6000000000000001`).

### Added

- `start_task` takes `observe: "camera"`: object poses are withheld from every tool output before `check_task`, `get_camera_view` returns raw pixels, the result carries each camera's pose, `fovy` and pixel convention, and the first `check_task` ends the episode (`episode_over` afterwards). Re-using a seed in the same server process marks a camera episode `contaminated`. `check_task` metrics include `observe`.
- `set_joints` preset `park`: folds the arm behind the base so the overhead camera sees the reachable plate.
- `benchtop-mcp eval`: runs Claude Code (`claude -p`, your existing login, API-key variables removed) or the built-in scripted policies over tasks and seeds behind a recording proxy, then scores every episode by replaying its recorded calls in a fresh server. Writes `results.jsonl`, `scorecard.md` (Wilson 95% intervals) and one `benchtop-run/1` file per episode.
- `benchtop-mcp replay RUN.json [--verify]`: re-simulates a run file and checks every call's result hash.
- `benchtop-mcp setup [--install] [--write CLIENT]`: self-tests the server, then prints Claude Code, Claude Desktop, Cursor and VS Code configs that start `node` by absolute path (no `npx`, git or network at start).
- MCP prompts `try_task {task_id, seed}` and `tour`.
- `examples/solve-stack-vision.mjs`, a pixels-only scripted reference for `stack` in camera mode.
- `npm run release:pack`: npm tarball, a pruned `.mcpb` bundle and `server.json` under the gitignored `release/` (nothing is published by it).
- `results/`: the first measured agent results (scripted reference, claude-haiku-5-5 in state and camera mode), with every run file.
- CI on GitHub Actions (Ubuntu, Node 22 and 24, no GPU).

### Fixed

- **`@mujoco/mujoco` is pinned to exactly 4.1.0.** The `^4.1.0` range let `npx github:...` and `setup --install` (which do not read `package-lock.json`) install 4.2.0, published on 2026-12-16. Under 4.2.0, `replay --verify` failed on 39 of the 84 committed run files (the README's hero run among them, at call 10) and 3 Haiku sort episodes changed outcome, so a fresh install could not reproduce the published results. `replay` now also prints a note when a run file was recorded with another MuJoCo build. Regression test: `floating @mujoco/mujoco range broke replay --verify of the committed results`.
- `examples/solve-stack.mjs` failed stack seeds 13 and 18: its retreat lift to z 0.09 m was out of reach above bases 0.213 m and 0.220 m out. It now falls back to the `closest_reachable` point the error returns.
- The examples started the server with the MCP SDK's default environment, so `BENCHTOP_OUT` and `TMPDIR` never reached it and renders always went to the OS temp directory. They now pass `BENCHTOP_*` and the temp-directory variables through.
- `scripts/record-demo.mjs` called `get_state` to find the viewer URL, which showed up as call No. 1 in the recorded notebook. It now reads the URL from the server's startup line.
- `npm test` ran `node --test test/`, which only Node 26 accepts. It now passes a glob that Node 22 and 24 also run.
- `test/e2e.test.mjs` no longer needs `ffprobe`: it reads the PNG header in Node.
- `setup --install-dir` with no directory swallowed the next flag; it is now a usage error. `pack-release --out DIR` no longer deletes the whole of `DIR`.
- The server instructions said every run is deterministic; they now say "on the same Node.js version". Run files recorded on Node 26.15.0 diverge at some call on Node 20.19.6 in 42 of 84 cases (see `docs/features/eval-harness.md`).
- `spawn_object`'s description gave the jaw opening as 0.09 m; the gripper accepts up to 0.095 m.

### Known issues (not fixed in this round)

- Replays are exact only on the Node major they were recorded on. The likely cause is `Math.pow` (`t ** n` in the minimum-jerk profile, `src/sim/world.ts`). A tested patch makes all 84 committed run files cross-version exact, but it shifts the physics slightly, so every committed run file would have to be recorded again.
- When a `sort_by_colour` block rests on the wall of its own bin, its criterion detail reads `in bin_red (wrong bin)`. The pass/fail and score are correct. Fixing the wording changes `check_task` output and would break `replay --verify` on a committed run file, so it waits for the same re-recording.

## 0.1.0 (main on 2026-12-16; no tag or npm release)

First public version: MuJoCo WASM world with the SO-ARM100 arm, top-down IK, grasping and collision monitor, four seeded tasks, the stdio MCP server, the live Three.js viewer and headless camera renders.
