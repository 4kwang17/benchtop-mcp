// benchtop-mcp setup: a first-run self-test, then MCP client configs that
// start benchtop with absolute paths, so a client launches it with no npx,
// git, PATH lookup or network (GUI apps often lack nvm's PATH).
//
//   benchtop-mcp setup [--install] [--write claude-desktop|cursor|vscode] [--no-open] [--skip-test] [--json]
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { NO_BROWSER_HELP } from "../viewer/headless.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const USAGE = `benchtop-mcp setup: check that benchtop runs on this machine, then print MCP
client configs that start it with absolute paths (no npx, git or network at start).

Usage: benchtop-mcp setup [options]

  --install            install this version with \`npm install --prefix <data dir>/<version>\`
                       and point the configs there (use it when running through npx:
                       npm may delete the npx cache, and the configs with it)
  --install-dir DIR    like --install, into DIR
  --write CLIENT       add benchtop to a client's config file, after backing the file up.
                       CLIENT: claude-desktop | cursor | vscode (repeat for several).
                       Without --write no client config is touched.
  --no-open            configs without --open (no viewer tab at the first tool call)
  --skip-test          skip the self-test
  --json               print one JSON object instead of text
  -h, --help           show this help

Data dir: ${dataHome()}`;

type Client = "claude-desktop" | "cursor" | "vscode";
const CLIENTS: Client[] = ["claude-desktop", "cursor", "vscode"];

interface Opts {
  install: boolean;
  installDir?: string;
  write: Client[];
  open: boolean;
  test: boolean;
  json: boolean;
}

interface Step {
  name: string;
  ok: boolean;
  ms?: number;
  detail?: string;
}

function parse(argv: string[]): Opts | number {
  const o: Opts = { install: false, write: [], open: true, test: true, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = (flag: string) => (a.startsWith(flag + "=") ? a.slice(flag.length + 1) : argv[++i]);
    if (a === "-h" || a === "--help") {
      process.stdout.write(USAGE + "\n");
      return 0;
    } else if (a === "--install") o.install = true;
    else if (a === "--install-dir" || a.startsWith("--install-dir=")) {
      // a missing value must not fall back to resolve("") = the current directory
      const dir = val("--install-dir");
      if (!dir || dir.startsWith("-")) return usageError(`--install-dir needs a directory, got ${dir === undefined ? "nothing" : JSON.stringify(dir)}`);
      o.install = true;
      o.installDir = resolve(dir);
    } else if (a === "--write" || a.startsWith("--write=")) {
      const c = val("--write") as Client;
      if (!CLIENTS.includes(c)) return usageError(`--write takes one of ${CLIENTS.join(", ")}, got ${c}`);
      if (!o.write.includes(c)) o.write.push(c);
    } else if (a === "--no-open") o.open = false;
    else if (a === "--skip-test") o.test = false;
    else if (a === "--json") o.json = true;
    else return usageError(`unknown argument: ${a}`);
  }
  return o;
}

function usageError(msg: string): number {
  process.stderr.write(`${msg}\n\n${USAGE}\n`);
  return 2;
}

// ------------------------------------------------------------------ paths --

function dataHome(): string {
  const p = platform();
  if (p === "darwin") return join(homedir(), "Library", "Application Support", "benchtop-mcp");
  if (p === "win32") return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "benchtop-mcp");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "benchtop-mcp");
}

function configHome(): string {
  const p = platform();
  if (p === "darwin") return join(homedir(), "Library", "Application Support");
  if (p === "win32") return process.env.APPDATA || join(homedir(), "AppData", "Roaming");
  return process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
}

const CONFIG_FILES: Record<Client, () => string> = {
  // Claude Desktop ships for macOS and Windows; Linux builds use the XDG path.
  "claude-desktop": () => join(configHome(), "Claude", "claude_desktop_config.json"),
  cursor: () => join(homedir(), ".cursor", "mcp.json"),
  vscode: () => join(configHome(), "Code", "User", "mcp.json"),
};

const readVersion = (root: string): string => JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

/** npm run through this node (no PATH lookup): <prefix>/lib/node_modules/npm on POSIX, <prefix>/node_modules/npm on Windows. */
function npm(): { cmd: string; pre: string[]; shell: boolean } {
  const bin = dirname(process.execPath);
  for (const cli of [join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"), join(bin, "node_modules", "npm", "bin", "npm-cli.js")]) {
    if (existsSync(cli)) return { cmd: process.execPath, pre: [cli], shell: false };
  }
  const env = process.env.npm_execpath;
  if (env && /npm-cli\.js$/.test(env) && existsSync(env)) return { cmd: process.execPath, pre: [env], shell: false };
  return { cmd: "npm", pre: [], shell: platform() === "win32" };
}

function runNpm(args: string[], cwd: string): string {
  const n = npm();
  const r = spawnSync(n.cmd, [...n.pre, ...args], { cwd, encoding: "utf8", shell: n.shell, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`npm ${args.join(" ")} failed (${r.status ?? r.signal}): ${(r.stderr || r.stdout || r.error?.message || "").trim().split("\n").slice(-5).join(" | ")}`);
  return r.stdout;
}

function dirBytes(dir: string): number {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) n += dirBytes(p);
    else if (e.isFile()) n += statSync(p).size;
  }
  return n;
}

interface Install {
  dir: string;
  root: string;
  bytes: number;
  ms: number;
  commands: string[];
  skipped?: string;
}

/** Pack the running package, then `npm install --prefix <dir>` that tarball (production deps only). */
function install(from: string, dir: string): Install {
  const root = join(dir, "node_modules", "benchtop-mcp");
  if (resolve(from) === resolve(root)) return { dir, root, bytes: dirBytes(dir), ms: 0, commands: [], skipped: "already running from this install" };
  const t0 = performance.now();
  mkdirSync(dir, { recursive: true });
  const packArgs = ["pack", from, "--pack-destination", dir, "--ignore-scripts", "--json"];
  const packed = JSON.parse(runNpm(packArgs, dir));
  const tgz = join(dir, packed[0].filename);
  const installArgs = ["install", "--prefix", dir, "--omit=dev", "--no-audit", "--no-fund", "--prefer-offline", tgz];
  runNpm(installArgs, dir);
  if (!existsSync(join(root, "dist", "cli.js"))) throw new Error(`npm install finished but ${root} has no dist/cli.js`);
  return { dir, root, bytes: dirBytes(dir), ms: performance.now() - t0, commands: [`npm ${packArgs.join(" ")}`, `npm ${installArgs.join(" ")}`] };
}

// --------------------------------------------------------------- checks --

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Wall time of `<node> <cli> --version`, the cheapest full start of the configured command. */
function launchTimes(node: string, cli: string, runs = 3): number[] {
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const r = spawnSync(node, [cli, "--version"], { encoding: "utf8" });
    ms.push(performance.now() - t0);
    if (r.status !== 0) throw new Error(`${node} ${cli} --version failed: ${(r.stderr || r.error?.message || "").trim()}`);
  }
  return ms;
}

/** Start the configured command over stdio with the MCP SDK client and exercise it. */
async function selfTest(node: string, cli: string): Promise<{ steps: Step[]; png?: string; renderer?: string; stderrTail: string }> {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const steps: Step[] = [];
  let stderr = "";
  const transport = new StdioClientTransport({ command: node, args: [cli, "--port", "0", "--no-open"], env: process.env as Record<string, string>, stderr: "pipe" });
  transport.stderr?.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
  const client = new Client({ name: "benchtop-setup", version: "1" });
  const timed = async <T>(name: string, fn: () => Promise<T>, detail: (r: T) => string | undefined): Promise<T | undefined> => {
    const t0 = performance.now();
    try {
      const r = await fn();
      steps.push({ name, ok: true, ms: performance.now() - t0, detail: detail(r) });
      return r;
    } catch (e) {
      steps.push({ name, ok: false, ms: performance.now() - t0, detail: (e as Error)?.message ?? String(e) });
      return undefined;
    }
  };
  const text = (res: any) => res.content?.find((c: any) => c.type === "text")?.text ?? "{}";
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res: any = await client.callTool({ name, arguments: args });
    const body = JSON.parse(text(res));
    if (res.isError) throw Object.assign(new Error(`${body.error}: ${body.message}`), { body });
    return body;
  };
  let png: string | undefined;
  let renderer: string | undefined;
  try {
    await timed("MCP initialize", () => client.connect(transport), () => undefined);
    if (!steps.at(-1)!.ok) return { steps, stderrTail: stderr };
    // MuJoCo (WASM) loads right after initialize; the first call waits for it
    const task = await timed("start_task stack seed 0 (waits for MuJoCo to load)", () => tool("start_task", { task_id: "stack", seed: 0 }), (r) => String(r.instruction).split(". ")[0]);
    await timed(
      "tools/list + prompts/list",
      async () => [(await client.listTools()).tools.length, (await client.listPrompts()).prompts.length],
      ([t, p]) => `${t} tools, ${p} prompts`,
    );
    if (task) {
      const view = await timed("overhead camera render (starts a headless browser)", () => tool("get_camera_view", { camera: "overhead", width: 320, height: 240 }), (r) => r.rendered_by);
      if (view) {
        png = view.saved_to;
        renderer = view.rendered_by;
      } else {
        const last = steps.at(-1)!;
        if (/no_renderer/.test(last.detail ?? "")) last.detail = `no_renderer. Fix: ${NO_BROWSER_HELP}`;
      }
    }
  } finally {
    await client.close().catch(() => {});
  }
  return { steps, png, renderer, stderrTail: stderr };
}

// -------------------------------------------------------------- configs --

function shq(s: string): string {
  if (/^[\w@%+=:,./\\-]+$/.test(s)) return s;
  return platform() === "win32" ? `"${s.replace(/"/g, '\\"')}"` : `'${s.replace(/'/g, `'\\''`)}'`;
}

function configs(node: string, args: string[]) {
  const entry = { command: node, args };
  return {
    claude_code: ["claude", "mcp", "add", "--scope", "user", "benchtop", "--", node, ...args].map(shq).join(" "),
    claude_desktop: { mcpServers: { benchtop: entry } },
    cursor: { mcpServers: { benchtop: entry } },
    vscode: { servers: { benchtop: { type: "stdio", ...entry } } },
  };
}

interface Written {
  client: Client;
  file: string;
  created: boolean;
  replaced: boolean;
  backup?: string;
  error?: string;
}

/** Merge the benchtop entry into a client config file. Backs the file up first; refuses files that are not plain JSON. */
function writeConfig(client: Client, file: string, snippet: Record<string, Record<string, unknown>>): Written {
  const key = Object.keys(snippet)[0];
  const entry = snippet[key].benchtop;
  try {
    let obj: Record<string, any> = {};
    let backup: string | undefined;
    const created = !existsSync(file);
    if (!created) {
      const text = readFileSync(file, "utf8");
      try {
        obj = text.trim() === "" ? {} : JSON.parse(text);
      } catch {
        throw new Error(`${file} is not plain JSON (comments or trailing commas?); add the snippet by hand`);
      }
      if (typeof obj !== "object" || obj === null || Array.isArray(obj)) throw new Error(`${file} does not hold a JSON object; add the snippet by hand`);
      backup = `${file}.benchtop-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      copyFileSync(file, backup);
    } else mkdirSync(dirname(file), { recursive: true });
    const servers = typeof obj[key] === "object" && obj[key] !== null ? obj[key] : {};
    const replaced = "benchtop" in servers;
    obj[key] = { ...servers, benchtop: entry };
    writeFileSync(file, JSON.stringify(obj, null, 2) + "\n");
    return { client, file, created, replaced, backup };
  } catch (e) {
    return { client, file, created: false, replaced: false, error: (e as Error).message };
  }
}

// ----------------------------------------------------------------- main --

const sec = (ms?: number) => (ms === undefined ? "" : `${(ms / 1000).toFixed(2)} s`);
const indent = (s: string, n = 4) => s.split("\n").map((l) => " ".repeat(n) + l).join("\n");

export async function main(argv: string[]): Promise<number> {
  const o = parse(argv);
  if (typeof o === "number") return o;
  const node = process.execPath;
  const runningFrom = PACKAGE_ROOT;
  const npxCache = runningFrom.split(sep).includes("_npx");
  const version = readVersion(runningFrom);
  const notes: string[] = [];

  let inst: Install | undefined;
  let root = runningFrom;
  if (o.install) {
    const dir = o.installDir ?? join(dataHome(), version);
    try {
      inst = install(runningFrom, dir);
      root = inst.root;
    } catch (e) {
      process.stderr.write(`setup: install failed: ${(e as Error).message}\n`);
      return 1;
    }
  } else if (npxCache) {
    notes.push(`You are running from npm's npx cache (${runningFrom}). npm can delete or replace that directory, which would break the configs below. Re-run with --install to keep a stable copy in ${join(dataHome(), version)}.`);
  }

  const cli = join(root, "dist", "cli.js");
  if (!existsSync(cli)) {
    process.stderr.write(`setup: ${cli} not found. In a git checkout, run \`npm run build\` first.\n`);
    return 1;
  }
  if (/[\\/](\.nvm|\.volta|\.?fnm|\.asdf|mise|n[\\/]versions)[\\/]/.test(node)) notes.push(`The node path is managed by a version manager (${node}). If you remove that Node version, run setup again.`);
  const args = [cli, ...(o.open ? ["--open"] : [])];
  const cfg = configs(node, args);

  let launch: number[];
  let test: Awaited<ReturnType<typeof selfTest>> | undefined;
  try {
    launch = launchTimes(node, cli);
  } catch (e) {
    process.stderr.write(`setup: ${(e as Error).message}\n`);
    return 1;
  }
  if (o.test) test = await selfTest(node, cli);
  const testOk = !test || test.steps.every((s) => s.ok);

  if (o.open) notes.push("--open opens the viewer at the first benchtop tool call; use setup --no-open for configs without it.");
  const written: Written[] = o.write.map((c) => writeConfig(c, CONFIG_FILES[c](), c === "vscode" ? cfg.vscode : c === "cursor" ? cfg.cursor : cfg.claude_desktop));

  if (o.json) {
    const out = {
      version,
      node,
      node_version: process.version,
      running_from: runningFrom,
      npx_cache: npxCache,
      install: inst ?? null,
      cli,
      launch_version_ms: launch.map((m) => Math.round(m)),
      launch_version_median_ms: Math.round(median(launch)),
      selftest: test ? { ok: testOk, steps: test.steps.map((s) => ({ ...s, ms: s.ms === undefined ? undefined : Math.round(s.ms) })), renderer: test.renderer ?? null, png: test.png ?? null } : null,
      configs: cfg,
      config_files: Object.fromEntries(CLIENTS.map((c) => [c, CONFIG_FILES[c]()])),
      written,
      notes,
    };
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
    return testOk && written.every((w) => !w.error) ? 0 : 1;
  }

  const L: string[] = [];
  L.push(`benchtop-mcp ${version} setup`, "");
  L.push(`  node     ${node} (${process.version})`);
  if (inst) L.push(inst.skipped ? `  install  ${inst.dir} (${inst.skipped})` : `  install  ${inst.dir}: ${(inst.bytes / 1e6).toFixed(1)} MB in ${sec(inst.ms)} via npm install --prefix`);
  L.push(`  server   ${cli}`);
  L.push(`  launch   \`node cli.js --version\` ${sec(median(launch))} (median of ${launch.length}); the configs below run node directly: no npx, git or network`);
  if (test) {
    L.push("", "Self-test: the configured command, started over stdio by the MCP SDK client");
    for (const s of test.steps) L.push(`  ${s.ok ? "ok  " : "FAIL"}  ${s.name.padEnd(52)} ${sec(s.ms).padStart(7)}${s.detail ? `   ${s.detail}` : ""}`);
    if (test.png) L.push(`        PNG ${test.png}`);
    if (!testOk && test.stderrTail.trim()) L.push("", "  server stderr (last lines):", indent(test.stderrTail.trim().split("\n").slice(-8).join("\n")));
  }
  L.push("", "Add benchtop to your MCP client");
  L.push("", "  Claude Code (user scope; run once in a terminal):", indent(cfg.claude_code));
  L.push("", `  Claude Desktop: merge into ${CONFIG_FILES["claude-desktop"]()} (or: setup --write claude-desktop)`, indent(JSON.stringify(cfg.claude_desktop, null, 2)));
  L.push("", `  Cursor: merge into ${CONFIG_FILES.cursor()} (or: setup --write cursor)`, indent(JSON.stringify(cfg.cursor, null, 2)));
  L.push("", `  VS Code: merge into ${CONFIG_FILES.vscode()} (or: setup --write vscode)`, indent(JSON.stringify(cfg.vscode, null, 2)));
  for (const w of written) {
    if (w.error) L.push("", `  ${w.client}: NOT written. ${w.error}`);
    else L.push("", `  ${w.client}: ${w.created ? "created" : "updated"} ${w.file}${w.replaced ? " (replaced the old benchtop entry)" : ""}${w.backup ? `; backup at ${w.backup}` : ""}. Restart the client.`);
  }
  if (notes.length) L.push("", "Notes", ...notes.map((n) => `  - ${n}`));
  process.stdout.write(L.join("\n") + "\n");
  return testOk && written.every((w) => !w.error) ? 0 : 1;
}
