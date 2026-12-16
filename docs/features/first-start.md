# First start: lazy `--open`, `setup`, prompts and release artifacts

This pass changes how benchtop starts, not what it simulates. The tools, physics, tasks and scores are untouched.

| | before (81ece71) | after (`alpha/first-start`) |
|---|---|---|
| `--open` | opens a browser tab every time an MCP client starts the server, including sessions that never use benchtop and `claude mcp list` health checks | opens the tab at the first benchtop tool call. `--open=start` keeps the old behaviour |
| client config | `npx -y github:4kwang17/benchtop-mcp`: git clone + npm install on a cold start, PATH lookup of `npx` | `benchtop-mcp setup` prints configs that run `node` and `cli.js` by absolute path, after a self-test |
| MCP prompts | `prompts/list` fails with -32601 | `try_task {task_id, seed}` and `tour` |
| subcommands | none | `setup`, plus `eval` and `replay` when their modules are in the build |
| release | none | `npm run release:pack`: npm tarball, a pruned `.mcpb` bundle and `server.json`, all under the gitignored `release/`, verified, nothing published |
| package metadata | description "Zero-install robot arm sandbox ...", keyword `benchmark` | description without "Zero-install", keyword `robot-arm` (see below) |

## For users

### One command to set it up

```sh
npx -y github:4kwang17/benchtop-mcp setup --install
```

This runs a self-test with the same command your MCP client will run, then prints ready-to-paste configs for Claude Code, Claude Desktop, Cursor and VS Code. `--install` first copies this version out of npm's npx cache, which npm may clean, into a versioned data directory (`~/.local/share/benchtop-mcp/<version>` on Linux) with `npm install --prefix`. The configs then point there. Without `--install`, setup warns when it runs from the npx cache.

Add `--write claude-desktop`, `--write cursor` or `--write vscode` to merge the entry into that client's config file. setup backs the file up first (`<file>.benchtop-backup-<time>`) and refuses files that are not plain JSON, such as a VS Code `mcp.json` with comments. Without `--write` it touches no client config. For Claude Code it prints a `claude mcp add --scope user ...` line to run yourself.

Real output (Linux, Node 26.15, run through npx from a tarball with a fresh `HOME`; `/home/you` stands for that home directory, and setup prints real absolute paths):

```text
benchtop-mcp 0.1.0 setup

  node     /home/you/.nvm/versions/node/v26.15.0/bin/node (v26.15.0)
  install  /home/you/.local/share/benchtop-mcp/0.1.0: 69.7 MB in 3.35 s via npm install --prefix
  server   /home/you/.local/share/benchtop-mcp/0.1.0/node_modules/benchtop-mcp/dist/cli.js
  launch   `node cli.js --version` 0.04 s (median of 3); the configs below run node directly: no npx, git or network

Self-test: the configured command, started over stdio by the MCP SDK client
  ok    MCP initialize                                        0.30 s
  ok    start_task stack seed 0 (waits for MuJoCo to load)    1.60 s   Stack block "blue_1" on top of block "orange_1"
  ok    tools/list + prompts/list                             0.01 s   13 tools, 2 prompts
  ok    overhead camera render (starts a headless browser)    2.88 s   headless (/usr/bin/google-chrome (egl))
        PNG /tmp/benchtop-mcp/view-0001-overhead.png

Add benchtop to your MCP client

  Claude Code (user scope; run once in a terminal):
    claude mcp add --scope user benchtop -- /home/you/.nvm/versions/node/v26.15.0/bin/node /home/you/.local/share/benchtop-mcp/0.1.0/node_modules/benchtop-mcp/dist/cli.js --open

  Claude Desktop: merge into /home/you/.config/Claude/claude_desktop_config.json (or: setup --write claude-desktop)
    {
      "mcpServers": {
        "benchtop": {
          "command": "/home/you/.nvm/versions/node/v26.15.0/bin/node",
          "args": [
            "/home/you/.local/share/benchtop-mcp/0.1.0/node_modules/benchtop-mcp/dist/cli.js",
            "--open"
          ]
        }
      }
    }
  ...
Notes
  - The node path is managed by a version manager (/home/you/.nvm/versions/node/v26.15.0/bin/node). If you remove that Node version, run setup again.
  - --open opens the viewer at the first benchtop tool call; use setup --no-open for configs without it.
```

The timings in that block come from the JSON form of the same run (`setup --install --json`). When no browser can be found, the render line reads `FAIL ... no_renderer. Fix: No Chromium-based browser was found ...` with the `npx playwright install chromium` fix, and setup exits 1 (checked in a bubblewrap sandbox that hides Chrome and the Playwright cache).

`setup --help` lists every option: `--install`, `--install-dir DIR`, `--write CLIENT`, `--no-open`, `--skip-test` and `--json`. `--install-dir` without a directory is a usage error (exit 2).

### `--open` now waits for the first tool call

| flag / env | when the viewer tab opens |
|---|---|
| `--open`, `BENCHTOP_OPEN=1` | at the first `tools/call`. If that call is `open_viewer`, the tool opens the only tab. If a viewer tab is already connected, nothing opens |
| `--open=start`, `BENCHTOP_OPEN=start` | when the server starts (what `--open` did in 0.1.0) |
| `--no-open` | never; overrides `BENCHTOP_OPEN` |

Listing tools, reading prompts and client health checks don't count as tool calls.

### Prompts

| prompt | arguments | what it asks the model to do |
|---|---|---|
| `try_task` | `task_id` (completion offered), `seed` (string, default 0) | start that task, look and plan, act, call `check_task`, report the score and criteria |
| `tour` | none | open the viewer, list the tasks, look through the overhead camera, solve stack seed 0, read the score |

I checked them over stdio with the MCP SDK client: `prompts/list`, `prompts/get` and `completion/complete` for `task_id`. I did not check how any client displays them. Claude Code's slash-command menu, for example, was not observed in this pass.

### Subcommands

`benchtop-mcp <name> ...` loads `dist/commands/<name>.js` (or `src/commands/<name>.ts` when run from source) and calls its `main(argv)`. The known names are `setup`, `eval` and `replay`. A known name whose module is missing prints `this build has no <name> command` and exits 1. Anything else unknown prints the help and exits 2, as before. `--help` lists only the commands present in the build. `--version`, `--help` and subcommands no longer load the MCP SDK or MuJoCo.

## Evidence

All numbers come from this Linux machine: 20 cores, Node 26.15.0, npm 11.21.3. The machine was shared with other jobs, so I give the load average next to each timing.

### Core baseline, before and after

| check | 81ece71 | after |
|---|---|---|
| `npm test` | 6/6 pass, 2.41 s test time (load 1.7). Same day as "after", same copy of 81ece71: 6/6, 1.94 s (load 0.9) | 9/9 pass: the same 6 plus 3 in `test/cli.test.mjs`, 8.07 s test time (load 0.7). The e2e test, which starts `dist/cli.js` in server mode, passes in 2.11 s. The lazy-open test takes 7.06 s, 5 s of it a deliberate idle wait |
| `node examples/solve-stack.mjs --seed 3 --views` | success true, score 1, 17 calls, offset 0.82 mm; wall 2.35, 2.36, 2.17 s (load 2.0). Interleaved with "after": 4.42 (first run, cold Chrome), 1.81, 1.87 s, median 1.87 s (load 0.8) | success true, score 1, 17 calls, offset 0.82 mm; 1.85, 1.81, 1.81 s, median 1.81 s (load 0.8) |
| MCP `initialize`, median of 5, 2 rounds interleaved | round medians 117 and 118 ms, median of all 10: 118 ms (load 0.8) | round medians 119 and 119 ms, median of all 10: 119 ms (load 0.8) |
| `node dist/cli.js --version` | 0.20-0.30 s (5 runs, load 8.5). Interleaved: 101-105 ms, median 104 ms (load 0.7) | 0.02 s (5 runs, load 12.7). Interleaved: 18-21 ms, median 20 ms (load 0.7) |

The "after" column is the final tree of this branch. `measure.mjs` (scratch) ran each side alternately: base, after, base, after. An earlier interleaved pass at load 2.2 gave the same picture: `initialize` 161 against 156 ms, the solve 1.85 against 1.80 s. `initialize` did not change measurably. The lazy imports in `cli.ts` save time only on paths that never start the server (`--version`, `--help`, subcommands).

### (a) No tab until the first tool call

These runs used a probe client (`--port 0`). A Node `--import` preload replaces `child_process.spawn` for detached spawns with the viewer URL, so it counts browser launches without opening a browser. The client connects, lists tools and prompts, and stays idle for 5 s. Then it calls `list_tasks` twice.

| server | tabs after 1.5 s | after 5 s idle | after 1st tool call | after 2nd |
|---|---|---|---|---|
| 81ece71 `--open` | 1 | 1 | 1 | 1 |
| after `--open` | 0 | 0 | 1 | 1 |
| after `--open=start` | 1 | 1 | 1 | 1 |
| after `BENCHTOP_OPEN=1` | 0 | 0 | 1 | 1 |
| after, no flag | 0 | 0 | 0 | 0 |

In a real client, I ran Claude Code 2.1.348 in a temporary `HOME` (`PATH=/usr/bin:/bin`, the same preload through `NODE_OPTIONS`) and checked a server with `claude mcp list`. With 81ece71 and `--open`, the health check alone launched 1 browser. With the command `setup` printed (`--open`), it reported `✔ Connected` and launched 0.

The regression test `test/cli.test.mjs` "--open waits for the first tool call; --open=start opens at startup" covers the first three rows plus `open_viewer` as the first call. It passes after. On a copy of 81ece71 it fails in two ways:
- As committed, it fails at connect (`MCP error -32000: Connection closed`): `--open=start` is an unknown argument there, and the server exits 2.
- In a variant where the eager server gets plain `--open` (0.1.0's open-at-start) and the `tour` prompt call is dropped (81ece71 has no prompts), it fails on the assertion itself: `--open opened a tab before any tool call`, `1 !== 0`.

### (b) The printed config starts in well under 0.3 s and needs no PATH

- `node <installed>/dist/cli.js --version`: 38, 37 and 40 ms (median 38 ms), measured by `setup --install --json` (load 7.8). Through npx from a tarball: 39, 43 and 41 ms. Re-run on the final tree (load 1.6): 21, 19 and 18 ms (median 19 ms). The same command started by hand under `env -i PATH=/usr/bin:/bin`: 28, 27 and 28 ms, including the shell's timing overhead.
- A GUI app may start MCP servers without nvm's PATH; that is the failure in [modelcontextprotocol/servers#64](https://github.com/modelcontextprotocol/servers/issues/64), "MCP Servers Don't Work with NVM", with 147 thumbs-up. I simulated such a launch with `PATH=/usr/bin:/bin` and a temp `HOME`. This machine has no system Node, so `npx` exists only under nvm.
  - The README's Claude Desktop entry (`"command": "npx", "args": ["-y", "github:4kwang17/benchtop-mcp", "--open"]`) failed with `spawn npx ENOENT` after 9 ms. Re-checked in this pass: the same error, after 2 ms.
  - The Claude Desktop entry that `setup --install --json` printed, launched exactly (same command and args) by the MCP SDK client, ran `initialize` in 233 ms. It solved stack seed 1 (success true, score 1, 13 tool calls after `start_task`) and rendered a 320x240 overhead PNG (ffprobe), headless through `/usr/bin/google-chrome (egl)`. It made 1 browser launch, at the first tool call.
  - Re-run on the final tree. `npx -y file:<release tgz> setup --install --json` ran with a fresh `HOME`, fresh XDG dirs and an empty npm cache. It took 7.47 s in all (load 1.6); the install inside it took 1.18 s, because npx had already fetched the dependencies into that cache. Every self-test step passed: initialize 126 ms, `start_task` 688 ms, the lists 7 ms, the overhead render 1.14 s. The printed Desktop entry, launched with `PATH=/usr/bin:/bin`, ran `initialize` in 122 ms with 0 browser launches. It then solved stack seed 1 (success true, score 1, 14 tool calls from `start_task` to `check_task`) and wrote a 320x240 PNG (ffprobe). That made 1 browser launch in total.
  - In Claude Code (temp `HOME`, `PATH=/usr/bin:/bin`), the printed `claude mcp add --scope user ...` line added the server, and `claude mcp list` reported `✔ Connected`.
- `setup --install` used `npm pack <running package>` and `npm install --prefix <data dir>/0.1.0 --omit=dev --prefer-offline <tgz>`. The install is 69.7 MB. It took 5.97 s with an empty npm cache (load 7.8), and 3.35 s from the npx cache after an `npx` run had fetched the dependencies.
- None of these checks read or wrote the real `~/.claude*`, `~/.config/Claude` or any other real client config. `HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME` and `npm_config_cache` pointed into temporary directories, which I deleted afterwards. For the final re-run I compared `stat` (mtime, size) before and after for 8 paths: `~/.claude.json`, `~/.claude/`, `~/.claude/settings.json`, `~/.config/Claude/`, its `claude_desktop_config.json`, `~/.cursor/mcp.json`, `~/.config/Code/User/mcp.json` and `~/.local/share/benchtop-mcp`. All were identical, and the last three were absent both times.

### (c) Release artifacts

`npm run release:pack` (`scripts/pack-release.mjs`) runs these steps:

1. Checks that the versions in `package.json`, `dist/server.js` and `mcpb/manifest.json` agree. Then it clears its own earlier outputs from the output directory (`benchtop-mcp-*.tgz`, `*.mcpb`, `server.json`, `mcpb-stage/`, `mcpb-verify/`) and nothing else.
2. Builds the package, then runs `npm pack` and checks the tarball with `npm publish --dry-run`. It fails if `docs/`, `test/`, `src/`, `scripts/`, `examples/`, `results/` or any GIF, MP4 or WebM file would ship.
3. Builds the `.mcpb`:
   - Unpacks the tarball into `server/` and runs `npm ci --omit=dev` from the lockfile.
   - Trims `three` to the 8 files the viewer's import graph reaches, plus what `require.resolve("three")` needs.
   - Drops `@mujoco/mujoco/mt/`, the multi-threaded build. `src/sim/mujoco.ts` imports `@mujoco/mujoco`, which exports `./mujoco.js` and `./mujoco.wasm`, and the bundle's smoke run below works without `mt/`.
   - Drops `*.ts` and `*.map` files from `node_modules`.
   - Zips the result with sorted entries, a fixed timestamp and Unix modes.
4. Fills `manifest.tools` from the server's own `tools/list` and writes `release/server.json`. That file is not tracked in git (see below).
5. Verifies the result:
   - The official validator, `@anthropic-ai/mcpb` 2.1.2 (`mcpb validate`, manifest_version 0.4, the latest that version knows), checks the manifest.
   - `mcpb unpack` extracts the bundle into `release/mcpb-verify/` (not the system temp dir), which is removed afterwards.
   - The script starts the extracted server the way the manifest says (`node ${__dirname}/server/dist/cli.js`) and runs `solveStack` seed 1 and an overhead render over stdio.

| artifact | size | check |
|---|---|---|
| `release/benchtop-mcp-0.1.0.tgz` | 1,005,522 B, 46 files, 3.31 MB unpacked (81ece71: 996,588 B) | `npm publish --dry-run`: ok, top level `LICENSE NOTICE README.md assets dist package.json viewer`: no `docs/`, `test/`, `src/`, GIF, MP4 or WebM |
| `release/benchtop-mcp-0.1.0.mcpb` | 9,072,024 B, 2001 files, 32.9 MB unpacked (scout estimate: about 12.0 MB) | `@anthropic-ai/mcpb` 2.1.2 (`mcpb --version`: 2.1.2) `validate`: "Manifest schema validation passes!"; `mcpb unpack` + node over stdio: initialize 0.12 s, stack seed 1 success, score 1, overhead PNG 320x240 (rendered here by Playwright's `chrome-headless-shell` 1255) |
| `release/server.json` | schema 2025-12-11, `io.github.4kwang17/benchtop-mcp`, npm + mcpb with `fileSha256` | ajv-cli 5.0.0 with ajv-formats 3.0.1 (draft-07) against `https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`: valid. Negative control, the same file with `name` lacking its `/`: invalid (`must match pattern`) |

`npm ci --omit=dev` installs 65.4 MB of `node_modules`. Pruning brings that to 29.5 MB. The builds are reproducible on this machine with this lockfile and npm version:
- Earlier: three consecutive builds gave the same tarball sha256 (`626d8a37…`), and the two builds after the last manifest change the same `.mcpb` sha256 (`962bd6fb…`).
- In this pass: two consecutive runs gave identical sha256 for all three files (tgz `6e1721e1…`, `.mcpb` `f7bdc8e1…`, `server.json` `9a7deb53…`).
- After the last `dist/` change, a run with `--out` pointing elsewhere and the final `release:pack` gave the same `.mcpb` sha256, `594c6887…`.

I did not test reproducibility on other machines. A whole `pack-release` run takes 5.7-6.7 s with a warm npm cache (9.0 s at most earlier), and the script's own Node process peaks at 303 MB RSS.

#### Why `server.json` is not in git

`server.json` points the MCP Registry at a release asset by URL and pins its `fileSha256`. No such release exists. The `.mcpb` hash changes with every change to `dist/`, `package.json`, the manifest or the lockfile. It has had four values so far:
- `962bd6fb` was the committed file;
- `80708655` came from one rebuild before this pass;
- `f7bdc8e1` followed the description, keyword and prompt-text change;
- `594c6887` followed the `setup --install-dir` fix.

A committed copy would be stale after almost any commit. So `release:pack` writes it to `release/server.json` (gitignored, like the `.tgz` and `.mcpb`), and `/server.json` at the repo root is gitignored too. The owner copies it at release time; see the release steps below.

### Install timing: tarball URL against `github:`

`run-timing.sh` (scratch) served the release tarball on `http://127.0.0.1:8765/` and ran each command 3 times from an empty directory. Each cold run got a fresh empty `npm_config_cache`, and each warm run reused it right after. Dependencies still came from registry.npmjs.org, and the `github:` runs cloned from GitHub, so network speed is part of both numbers.

| command (`... --version`) | cold, s | warm, s | median cold / warm |
|---|---|---|---|
| `npx -y --prefer-offline http://127.0.0.1:8765/benchtop-mcp-0.1.0.tgz` | 6.51, 7.52, 6.62 (load 5.2-5.5) | 0.38, 0.36, 0.40 | **6.62 / 0.38** |
| `npx -y github:4kwang17/benchtop-mcp` (main = 81ece71) | 22.48, 50.93, 39.85 (load 5.9-8.6) | 3.47, 27.42, 3.63 | **39.85 / 3.63** |

The scout's earlier numbers were 16.7 s cold (idle) and 4.3-7.2 s warm for `github:`, and 4.92-6.49 s cold and 0.30 s warm for a local tarball. My numbers agree in direction, but the `github:` cold times spread widely (22-51 s), so treat them as network-bound. Even warm, `npx github:` resolves the repository over the network on every start, which is where its 3.5 s goes. With the absolute-path config from `setup`, startup costs only the 38 ms `--version` above, because nothing is resolved at all.

### Package description

The description was "Zero-install robot arm sandbox ...". "Zero-install" was not true:
- `npx -y github:` clones with git and installs about 80 MB of dependencies; cold starts took 22.5, 50.9 and 39.9 s above.
- Camera views need a Chrome or Chromium.

It now reads "Robot-arm sandbox for AI agents: MuJoCo (WASM) physics in a Node.js MCP server, no Python or ROS, with a live Three.js viewer in your browser." The dependency list backs "no Python or ROS": six npm packages, MuJoCo as its official WebAssembly build.

The other metadata changed the same way:
- The `benchmark` keyword is `robot-arm` in `package.json` and `mcpb/manifest.json`. The project review reported two findings that I did not re-run in this pass:
  - on 81ece71, `pick_place` and `wall_transfer` seed 1 score 1 without the arm moving;
  - claude-haiku-5-5 solved 19 of 20 state-mode episodes and used no camera view in 18 of them.

  Until a camera-mode result shows the tasks separating models, the package metadata does not call them a benchmark.
- The `try_task` prompt description says "one task" instead of "one benchmark task".

`list_tasks`'s own description ("List the benchmark tasks") lives in `src/server.ts`, outside this package, and is copied into the manifest as is.

### Bugs found and fixed in this pass

| bug | before (bde770f/eed9cf4 copy) | after | test |
|---|---|---|---|
| `setup --install-dir` with no value fell back to `resolve("")`, the current directory, and swallowed the next flag | `setup --install-dir --skip-test --json` installed 69.7 MB into a directory named `./--skip-test` and ran the self-test it was told to skip (exit 0) | exit 2, `--install-dir needs a directory, got "--skip-test"`; nothing installed | an assertion in the dispatcher test of `test/cli.test.mjs`, commented with the bug, to stay within the package's 3 test cases |
| `pack-release --out DIR` ran `rmSync(DIR, { recursive: true })`, so `--out .` or `--out ~/Desktop` would delete that directory | `--out <dir holding keep.txt> --skip-build --no-verify`: `keep.txt` gone | `keep.txt` kept; only the script's own outputs are replaced | none automated. The script runs `npm pack` and `npm ci`, too slow for a lean suite, and the package caps new test cases at 3. Checked by hand as shown |

Each "before" ran on a `git archive` copy of the branch head before the fix, in a scratch directory.

## Prior art

| project | what it is | difference |
|---|---|---|
| [supermemoryai/install-mcp](https://github.com/supermemoryai/install-mcp) (196 stars, pushed 2026-12-10) | writes a server into a client's config | its README says it "converts simple package names to `npx package-name`", so the config still depends on `npx` being on the client's PATH; it does not test the server |
| [arcadeai-labs/smithery-cli](https://github.com/arcadeai-labs/smithery-cli) (847 stars) | registry installer and manager | no self-test of the installed server |
| [modelcontextprotocol/mcpb](https://github.com/modelcontextprotocol/mcpb) (2203 stars) | the MCP Bundle format and its CLI | not a competitor: `pack-release` produces a bundle in this format and checks it with that CLI |
| [modelcontextprotocol/servers#64](https://github.com/modelcontextprotocol/servers/issues/64) (147 thumbs-up, closed) | the nvm / GUI-PATH failure | the failure that absolute paths avoid; reproduced above with `spawn npx ENOENT` |

A config writer is not new. What this package adds for benchtop is narrower: the printed command is self-tested before you paste it (physics, tools, prompts and a real camera render, with timings), it carries no PATH or network dependency, and the release can be installed without git.

## Limits

- Linux only. macOS and Windows code paths (data dir, client config paths, npm lookup, shell quoting) are written but untested. Claude Desktop, Cursor and VS Code were not run. Their configs follow each client's documented format, and the Desktop entry was exercised only by launching its command with the MCP SDK client. Claude Desktop has no official Linux build; the Linux path `~/.config/Claude/claude_desktop_config.json` is what unofficial builds use.
- The GUI environment was simulated with `PATH=/usr/bin:/bin`. A real GUI launch on macOS may differ in other ways.
- The `.mcpb` was not installed into Claude Desktop, and the Node version Claude Desktop ships was not checked. The manifest asks for Node >= 20.19.0.
- The absolute `node` path breaks if that Node version is removed (nvm). setup says so; re-running it fixes the config.
- `mcpb/manifest.json` declares `darwin`, `win32` and `linux`, because every bundled dependency is JavaScript or WebAssembly. Only Linux was exercised.
- The prompts were checked over stdio only. How a client shows them (for example as slash commands) was not observed.
- The `pack-release --out` fix has no automated test (see the bug table).
- Nothing was published. The name `benchtop-mcp` was free on npm on 2026-12-17 (`npm view benchtop-mcp`: 404). Publishing to npm, creating a GitHub release and submitting `server.json` are the owner's decisions.

## Release steps (manual)

None of these steps was run in this pass. Version numbers below are for 0.2.0, the version on `main` after the integration of this branch.

```sh
npm run release:pack                       # release/benchtop-mcp-<v>.tgz, .mcpb and server.json (all gitignored)
gh release create v0.2.0 release/benchtop-mcp-0.2.0.mcpb release/benchtop-mcp-0.2.0.tgz
npm publish ./release/benchtop-mcp-0.2.0.tgz   # optional; keep the ./ (a bare release/... is read as a GitHub repo)
cp release/server.json server.json         # optional, for the MCP Registry: /server.json is gitignored
mcp-publisher publish
```

Run `release:pack` on the exact commit you tag, and upload the `.mcpb` from the same run that wrote `release/server.json`: the registry entry's `fileSha256` must match the uploaded file. Once a release exists, the tarball URL can replace `github:` in configs:

```sh
npx -y https://github.com/4kwang17/benchtop-mcp/releases/download/v0.2.0/benchtop-mcp-0.2.0.tgz setup --install
```
