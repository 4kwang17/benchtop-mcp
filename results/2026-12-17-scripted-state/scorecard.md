# benchtop eval: scripted reference policies, observe=state

44 episodes (pick_place seeds 0-7; stack seeds 0-19; sort_by_colour seeds 0-7; wall_transfer seeds 0-7), observe=state, run 2026-12-17.
Every score is the check_task of a replay of the episode's recorded tool calls in a fresh server. The agent's own check_task results are not used. An invalid episode counts as a failure.

| task | success | rate | Wilson 95% CI | mean score | median calls | median wall s | camera views per episode | collisions (sum) | invalid | replay = recording | CLI list-price cost |
|---|---|---|---|---|---|---|---|---|---|---|---|
| pick_place | 8/8 | 100% | 68%-100% | 1.00 | 12.0 | 1.0 | 0.00 (8 with none) | 0 | 0 | 8/8 | - |
| stack | 20/20 | 100% | 84%-100% | 1.00 | 12.0 | 1.0 | 0.00 (20 with none) | 0 | 0 | 20/20 | - |
| sort_by_colour | 8/8 | 100% | 68%-100% | 1.00 | 39.0 | 1.4 | 0.00 (8 with none) | 0 | 0 | 8/8 | - |
| wall_transfer | 8/8 | 100% | 68%-100% | 1.00 | 12.0 | 1.0 | 0.00 (8 with none) | 0 | 0 | 8/8 | - |
| all | 44/44 | 100% | 92%-100% | 1.00 | 12.0 | 1.0 | 0.00 (44 with none) | 0 | 0 | 44/44 | - |

## Setup

- agent: scripted/policies.ts
- benchtop 0.1.0 at commit a4a15ac; Node v26.15.0; MuJoCo WASM 4.1.0
- replayed check_task reports metrics.observe equal to the requested mode: 44/44 episodes

## Episodes

| task | seed | success | score | valid | calls | camera views | collisions | wall s | live check said | notes |
|---|---|---|---|---|---|---|---|---|---|---|
| pick_place | 0 | yes | 1 | yes | 12 | 0 | 0 | 1.1 | success |  |
| pick_place | 1 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| pick_place | 2 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| pick_place | 3 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| pick_place | 4 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| pick_place | 5 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| pick_place | 6 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| pick_place | 7 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 0 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 1 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 2 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 3 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 4 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 5 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 6 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 7 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 8 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 9 | yes | 1 | yes | 12 | 0 | 0 | 1.2 | success |  |
| stack | 10 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 11 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 12 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 13 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 14 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 15 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 16 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 17 | yes | 1 | yes | 12 | 0 | 0 | 1.1 | success |  |
| stack | 18 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| stack | 19 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| sort_by_colour | 0 | yes | 1 | yes | 39 | 0 | 0 | 1.4 | success |  |
| sort_by_colour | 1 | yes | 1 | yes | 39 | 0 | 0 | 1.4 | success |  |
| sort_by_colour | 2 | yes | 1 | yes | 39 | 0 | 0 | 1.4 | success |  |
| sort_by_colour | 3 | yes | 1 | yes | 39 | 0 | 0 | 1.4 | success |  |
| sort_by_colour | 4 | yes | 1 | yes | 39 | 0 | 0 | 1.4 | success |  |
| sort_by_colour | 5 | yes | 1 | yes | 39 | 0 | 0 | 1.4 | success |  |
| sort_by_colour | 6 | yes | 1 | yes | 39 | 0 | 0 | 1.4 | success |  |
| sort_by_colour | 7 | yes | 1 | yes | 39 | 0 | 0 | 1.4 | success |  |
| wall_transfer | 0 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| wall_transfer | 1 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| wall_transfer | 2 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| wall_transfer | 3 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| wall_transfer | 4 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| wall_transfer | 5 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| wall_transfer | 6 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
| wall_transfer | 7 | yes | 1 | yes | 12 | 0 | 0 | 1.0 | success |  |
