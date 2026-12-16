# benchtop eval: Claude Code, claude-haiku-5-5, observe=state

20 episodes (4 task(s) x seeds 0-4), observe=state, run 2026-12-17.
Every score is the check_task of a replay of the episode's recorded tool calls in a fresh server. The agent's own check_task results are not used. An invalid episode counts as a failure.

| task | success | rate | Wilson 95% CI | mean score | median calls | median wall s | camera views per episode | collisions (sum) | invalid | replay = recording | CLI list-price cost |
|---|---|---|---|---|---|---|---|---|---|---|---|
| pick_place | 5/5 | 100% | 57%-100% | 1.00 | 11.0 | 15.1 | 0.00 (5 with none) | 0 | 0 | 5/5 | $0.016 |
| stack | 5/5 | 100% | 57%-100% | 1.00 | 13.0 | 20.6 | 0.20 (4 with none) | 0 | 0 | 5/5 | $0.032 |
| sort_by_colour | 5/5 | 100% | 57%-100% | 1.00 | 47.0 | 55.3 | 0.00 (5 with none) | 6 | 0 | 5/5 | $0.049 |
| wall_transfer | 5/5 | 100% | 57%-100% | 1.00 | 12.0 | 17.8 | 0.00 (5 with none) | 0 | 0 | 5/5 | $0.018 |
| all | 20/20 | 100% | 84%-100% | 1.00 | 12.5 | 18.3 | 0.05 (19 with none) | 6 | 0 | 20/20 | $0.115 |

## Setup

- agent: claude-code/2.1.349 model=claude-haiku-5-5
- CLI: 2.1.349 (Claude Code)
- benchtop 0.1.0 at commit a4a15ac; Node v26.15.0; MuJoCo WASM 4.1.0
- prompt v1 (sha256 2991270aff8d), with this episode's task and seed:

```text
You are being evaluated on a simulated robot-arm task. Use only the benchtop MCP tools.

1. Call start_task once with exactly these arguments: {"task_id":"<task>","seed":<seed>}.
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
| pick_place | 0 | yes | 1 | yes | 11 | 0 | 0 | 15.1 | success |  |
| pick_place | 1 | yes | 1 | yes | 11 | 0 | 0 | 13.2 | success |  |
| pick_place | 2 | yes | 1 | yes | 12 | 0 | 0 | 16.0 | success |  |
| pick_place | 3 | yes | 1 | yes | 11 | 0 | 0 | 14.3 | success |  |
| pick_place | 4 | yes | 1 | yes | 12 | 0 | 0 | 15.1 | success |  |
| stack | 0 | yes | 1 | yes | 12 | 0 | 0 | 15.1 | success |  |
| stack | 1 | yes | 1 | yes | 13 | 0 | 0 | 20.3 | success |  |
| stack | 2 | yes | 1 | yes | 57 | 1 | 0 | 71.9 | success |  |
| stack | 3 | yes | 1 | yes | 14 | 0 | 0 | 23.7 | success |  |
| stack | 4 | yes | 1 | yes | 13 | 0 | 0 | 20.6 | success |  |
| sort_by_colour | 0 | yes | 1 | yes | 57 | 0 | 3 | 66.4 | success |  |
| sort_by_colour | 1 | yes | 1 | yes | 50 | 0 | 0 | 92.7 | success |  |
| sort_by_colour | 2 | yes | 1 | yes | 47 | 0 | 3 | 55.3 | success |  |
| sort_by_colour | 3 | yes | 1 | yes | 28 | 0 | 0 | 28.3 | success |  |
| sort_by_colour | 4 | yes | 1 | yes | 36 | 0 | 0 | 28.5 | success |  |
| wall_transfer | 0 | yes | 1 | yes | 11 | 0 | 0 | 16.9 | success |  |
| wall_transfer | 1 | yes | 1 | yes | 13 | 0 | 0 | 18.2 | success |  |
| wall_transfer | 2 | yes | 1 | yes | 12 | 0 | 0 | 17.8 | success |  |
| wall_transfer | 3 | yes | 1 | yes | 11 | 0 | 0 | 18.3 | success |  |
| wall_transfer | 4 | yes | 1 | yes | 12 | 0 | 0 | 14.8 | success |  |
