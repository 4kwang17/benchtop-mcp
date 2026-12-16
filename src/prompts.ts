// MCP prompts: ready-made first requests a client can offer its user (how a
// client displays them, e.g. as slash commands, was not checked). They only
// produce text; the client's model does the work through the tools.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { completable } from "@modelcontextprotocol/sdk/server/completable.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { TASKS } from "./sim/tasks.ts";

const ids = () => TASKS.map((t) => t.id);

function tryTaskText(taskId: string, seed: number): string {
  const task = TASKS.find((t) => t.id === taskId)!;
  return [
    `Use the benchtop tools to solve the "${task.id}" task with seed ${seed}. ${task.summary}`,
    "",
    `1. Call start_task with {"task_id": "${task.id}", "seed": ${seed}} and read the instruction.`,
    "2. Read exact poses with get_state. Call get_camera_view (overhead) if you want to look at the scene.",
    "3. Plan top-down grasps as the server instructions describe, then act with gripper and move_arm_to. If a tool returns an error, its message says how to recover.",
    "4. Finish with check_task. Report success, the score and each criterion's measured detail, and how many tool calls you used.",
  ].join("\n");
}

const TOUR = [
  "Give me a short tour of benchtop, the simulated robot-arm bench.",
  "",
  "1. Call open_viewer so I can watch in my browser (skip it if I said I don't want a browser tab).",
  "2. Call list_tasks and tell me in one line each what the tasks are.",
  '3. Start the stack task with seed 0 (start_task {"task_id": "stack", "seed": 0}) and look at it with get_camera_view (overhead). Describe what you see in two sentences.',
  "4. Solve it: pick the top block and put it on the base block, as the instruction says.",
  "5. Call check_task and summarise the result: success, score, the measured offset and the number of tool calls.",
  "6. End by suggesting one other task and seed I could try with the try_task prompt.",
].join("\n");

/** Register try_task and tour. Call before connecting the server to a transport. */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "try_task",
    {
      title: "Try a benchtop task",
      description: `Ask the model to solve one task (${ids().join(", ")}) for a seed and report the check_task score.`,
      argsSchema: {
        task_id: completable(z.string().describe(`task id: ${ids().join(" | ")}`), (v) => ids().filter((id) => id.startsWith(v ?? ""))),
        seed: z.string().optional().describe("layout seed, a whole number (default 0)"),
      },
    },
    ({ task_id, seed }) => {
      if (!ids().includes(task_id)) throw new McpError(ErrorCode.InvalidParams, `unknown task_id "${task_id}"; use one of ${ids().join(", ")}`);
      const s = seed === undefined || seed.trim() === "" ? 0 : Number(seed);
      if (!Number.isInteger(s) || s < 0 || s > 2 ** 31) throw new McpError(ErrorCode.InvalidParams, `seed must be a whole number from 0 to 2^31, got "${seed}"`);
      return {
        description: `Solve ${task_id} (seed ${s}) with the benchtop tools`,
        messages: [{ role: "user", content: { type: "text", text: tryTaskText(task_id, s) } }],
      };
    },
  );

  server.registerPrompt(
    "tour",
    {
      title: "Tour of benchtop",
      description: "A first run: open the viewer, list the tasks, look through the overhead camera, solve the stack task and read the score.",
    },
    () => ({
      description: "A guided first run of benchtop",
      messages: [{ role: "user", content: { type: "text", text: TOUR } }],
    }),
  );
}
