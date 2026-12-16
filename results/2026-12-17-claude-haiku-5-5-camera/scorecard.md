# benchtop eval: Claude Code, claude-haiku-5-5, observe=camera

20 episodes (4 task(s) x seeds 0-4), observe=camera, run 2026-12-17.
Every score is the check_task of a replay of the episode's recorded tool calls in a fresh server. The agent's own check_task results are not used. An invalid episode counts as a failure.

| task | success | rate | Wilson 95% CI | mean score | median calls | median wall s | camera views per episode | collisions (sum) | invalid | replay = recording | CLI list-price cost |
|---|---|---|---|---|---|---|---|---|---|---|---|
| pick_place | 5/5 | 100% | 57%-100% | 1.00 | 14.0 | 26.9 | 4.40 (0 with none) | 2 | 0 | 5/5 | $0.039 |
| stack | 4/5 | 80% | 38%-96% | 0.90 | 18.0 | 36.0 | 5.40 (0 with none) | 1 | 0 | 5/5 | $0.046 |
| sort_by_colour | 2/5 | 40% | 12%-77% | 0.85 | 84.0 | 95.2 | 12.60 (0 with none) | 22 | 0 | 5/5 | $0.150 |
| wall_transfer | 5/5 | 100% | 57%-100% | 1.00 | 13.0 | 24.6 | 1.80 (0 with none) | 0 | 0 | 5/5 | $0.026 |
| all | 16/20 | 80% | 58%-92% | 0.94 | 17.5 | 35.7 | 6.05 (0 with none) | 25 | 0 | 20/20 | $0.261 |

## Setup

- agent: claude-code/2.1.349 model=claude-haiku-5-5
- CLI: 2.1.349 (Claude Code)
- benchtop 0.1.0 at commit a4a15ac; Node v26.15.0; MuJoCo WASM 4.1.0
- prompt v1 (sha256 9fd0fa1eace6), with this episode's task and seed:

```text
You are being evaluated on a simulated robot-arm task. Use only the benchtop MCP tools.

1. Call start_task once with exactly these arguments: {"task_id":"<task>","seed":<seed>,"observe":"camera"}.
2. Complete the task using the arm, gripper and observation tools.
3. Do not call reset_scene, spawn_object, remove_object or start_task again: any of them voids the episode.
4. When you think the task is done, call check_task, then stop and reply with a one-line summary.

Your score is the state of the scene after your last tool call. There is no user to answer questions; work on your own until you finish.
```

- invocation: `claude -p <prompt> --strict-mcp-config --mcp-config <tmp>/mcp.json --tools "" --allowedTools 'mcp__benchtop__*' --output-format stream-json --verbose --model claude-haiku-5-5 --setting-sources local --disable-slash-commands --no-session-persistence --max-budget-usd 0.5`
- removed from the CLI's environment (names only): CLAUDECODE, CLAUDE_CODE_CHILD_NOTES_DIR, CLAUDE_CODE_CHILD_SESSION, CLAUDE_CODE_ENTRYPOINT, CLAUDE_CODE_EXECPATH, CLAUDE_CODE_MESSAGING_SOCKET, CLAUDE_CODE_MESSAGING_TOKEN, CLAUDE_CODE_PLUGIN_DIRS, CLAUDE_CODE_SEND_FEEDBACK, CLAUDE_CODE_SESSION_ATTENDED, CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS, CLAUDE_EFFORT, CLAUDE_PID
- replayed check_task reports metrics.observe equal to the requested mode: 20/20 episodes

## Preflight and confounds

- init event listed only mcp__benchtop__* tools: 20/20 episodes
- benchtop server connected at init: 20/20
- auth (init apiKeySource): none ("none" = the CLI's own subscription login, no API key)
- hooks run: 0; skills listed: 0; slash commands: 2
- plugins still reported by the CLI: cc-plugin-agents-md, cc-plugin-telemetry, cc-plugin-privacy, cc-plugin-plugin-authoring, cc-plugin-flag-gate, cc-plugin-flag, cc-plugin-verbs, cc-plugin-easel (confound: they ship with the CLI and cannot be switched off from the command line)
- CLAUDE.md / AGENTS.md files visible from the episode directory: none
- --safe-mode is not used: with CLI 2.1.348 it also dropped the --mcp-config server (init listed no tools)

## Episodes

| task | seed | success | score | valid | calls | camera views | collisions | wall s | live check said | notes |
|---|---|---|---|---|---|---|---|---|---|---|
| pick_place | 0 | yes | 1 | yes | 23 | 6 | 1 | 50.8 | success |  |
| pick_place | 1 | yes | 1 | yes | 13 | 2 | 0 | 23.9 | success |  |
| pick_place | 2 | yes | 1 | yes | 14 | 2 | 0 | 26.9 | success |  |
| pick_place | 3 | yes | 1 | yes | 30 | 9 | 1 | 55.0 | success |  |
| pick_place | 4 | yes | 1 | yes | 14 | 3 | 0 | 25.9 | success |  |
| stack | 0 | yes | 1 | yes | 18 | 5 | 0 | 35.3 | success |  |
| stack | 1 | yes | 1 | yes | 17 | 4 | 0 | 36.0 | success |  |
| stack | 2 | no | 0.497 | yes | 35 | 9 | 1 | 87.7 | failure |  |
| stack | 3 | yes | 1 | yes | 20 | 7 | 0 | 42.0 | success |  |
| stack | 4 | yes | 1 | yes | 15 | 2 | 0 | 22.9 | success |  |
| sort_by_colour | 0 | yes | 1 | yes | 52 | 6 | 2 | 67.5 | success |  |
| sort_by_colour | 1 | yes | 1 | yes | 103 | 13 | 6 | 113.3 | success |  |
| sort_by_colour | 2 | no | 0.75 | yes | 110 | 27 | 8 | 213.3 | failure |  |
| sort_by_colour | 3 | no | 0.75 | yes | 34 | 3 | 1 | 39.2 | failure |  |
| sort_by_colour | 4 | no | 0.75 | yes | 84 | 14 | 5 | 95.2 | failure |  |
| wall_transfer | 0 | yes | 1 | yes | 14 | 2 | 0 | 30.2 | success |  |
| wall_transfer | 1 | yes | 1 | yes | 12 | 1 | 0 | 24.6 | success |  |
| wall_transfer | 2 | yes | 1 | yes | 15 | 2 | 0 | 25.8 | success |  |
| wall_transfer | 3 | yes | 1 | yes | 13 | 2 | 0 | 21.4 | success |  |
| wall_transfer | 4 | yes | 1 | yes | 13 | 2 | 0 | 22.0 | success |  |
