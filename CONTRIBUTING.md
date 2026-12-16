# Contributing to benchtop-mcp

Thanks for looking. Bug reports with a seed and the exact tool calls are the most useful thing you can send: the simulation is deterministic on a given Node major and the pinned MuJoCo build, so a seed plus calls reproduces a bug exactly.

## Set up

```sh
git clone https://github.com/4kwang17/benchtop-mcp && cd benchtop-mcp
npm install
npm test                      # tsc build, then 18 tests: rule and regression tests plus one stdio end-to-end test
```

To run the tests you need a Node.js with built-in type stripping for the `.ts` tests: 22.18 or newer (the suite passed on 22.24, 24.24 and 26.15). The built server itself runs on Node 20.19+. Camera renders need a Chrome or Chromium; `npx playwright install chromium` gets one. `BENCHTOP_GL=swiftshader` forces CPU rendering, which is what CI uses.

`dist/` is committed so that `npx github:4kwang17/benchtop-mcp` needs no build step. Run `npm run build` and commit `dist/` together with your `src/` change; CI fails if they differ.

## Tests

The suite is deliberately small:

- one test per rule (scoring, the task guard, camera-mode leaks, collisions, reach, the CLI dispatcher, ...);
- for every rule bug that gets fixed, one edge-case regression test named after the bug (for example `pick_place respawn in zone is not success`);
- one end-to-end test that starts the built server over stdio with the MCP SDK client, solves a task and renders a camera image.

Please follow the same pattern: no tests of labels, colours or layout geometry.

## Changes that touch physics or tool output

`results/` holds published run files whose every tool result is pinned by a SHA-256 hash. Any change to the physics, to a tool's output text, or to `check_task` makes `benchtop-mcp replay --verify` fail on those files. If your change does that, say so in the pull request; the committed results then have to be recorded again (scripted rows are free, model rows cost subscription quota).

To check:

```sh
for f in results/*/runs/*.json; do node dist/cli.js replay "$f" --verify >/dev/null || echo "DIVERGES: $f"; done
```

Replays are exact only on the Node major that recorded the file (26 for the committed results) and on the same MuJoCo build. `@mujoco/mujoco` is pinned to an exact version for that reason: bumping it is a physics change, so the committed results have to be recorded again in the same pull request.

## Demo media

`npm run demo:record` re-renders `docs/demo.gif` (and an untracked `docs/demo.mp4`) by replaying `results/2026-12-17-claude-haiku-5-5-camera/runs/stack-s0.json` in front of the viewer. `node scripts/record-demo.mjs` without `--run` records the scripted stack agent instead. Keep every committed media file under 4 MB.

## Releasing (maintainer)

Nothing is published automatically. `npm run release:pack` writes the npm tarball, the `.mcpb` bundle and an MCP Registry `server.json` into the gitignored `release/` directory and verifies them. `server.json` is not committed because it pins the `.mcpb` file's SHA-256, which changes with every `dist/` change; copy it from `release/` at release time. The full manual steps are in [docs/features/first-start.md](docs/features/first-start.md#release-steps-manual).

## Code of conduct

Be kind and specific. Assume good faith.
