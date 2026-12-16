#!/usr/bin/env node
// Builds the release artifacts without publishing anything:
//   release/benchtop-mcp-<v>.tgz    npm pack, checked with `npm publish --dry-run`
//   release/benchtop-mcp-<v>.mcpb   MCP Bundle for Claude Desktop: dist + production
//                                   node_modules (npm ci --omit=dev), pruned, zipped
//                                   with fixed timestamps so rebuilds are byte-identical
//   release/server.json             MCP Registry entry (npm + mcpb with fileSha256). Not
//                                   committed: its hash changes with every dist/ change, so
//                                   it is copied to the repo root only at release time
// and verifies the bundle: the official MCPB validator checks the manifest, the
// official unpacker extracts the .mcpb, and the extracted server, started the way
// the manifest says, must solve the stack task and render a camera image.
//
//   node scripts/pack-release.mjs [--out release] [--skip-build] [--no-verify]
//
// Publishing (npm publish, a GitHub release, the MCP Registry) stays a manual step.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const opt = (f, d) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const out = resolve(root, opt("--out", "release"));
const MCPB_TOOL = "@anthropic-ai/mcpb@2.1.2"; // the official MCPB CLI (validate, unpack); run through npx, not a dependency
const REPO = "https://github.com/4kwang17/benchtop-mcp";
const MCP_NAME = "io.github.4kwang17/benchtop-mcp";

const t0 = performance.now();
const say = (s) => process.stdout.write(s + "\n");
const mb = (n) => `${(n / 1e6).toFixed(2)} MB (${n.toLocaleString("en-US")} B)`;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const nodeBin = dirname(process.execPath);
const npmCli = [join(nodeBin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"), join(nodeBin, "node_modules", "npm", "bin", "npm-cli.js")].find(existsSync);
function npm(args, cwd = root) {
  const r = npmCli
    ? spawnSync(process.execPath, [npmCli, ...args], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
    : spawnSync("npm", args, { cwd, encoding: "utf8", shell: process.platform === "win32", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`npm ${args.join(" ")} failed:\n${r.stderr || r.stdout}`);
  return r.stdout;
}
function npx(args, cwd = root) {
  const npxCli = npmCli && join(dirname(npmCli), "npx-cli.js");
  const r = npxCli && existsSync(npxCli)
    ? spawnSync(process.execPath, [npxCli, "-y", ...args], { cwd, encoding: "utf8" })
    : spawnSync("npx", ["-y", ...args], { cwd, encoding: "utf8", shell: process.platform === "win32" });
  return { ok: r.status === 0, text: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}
function walk(dir, base = dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, base, acc);
    else if (e.isFile()) acc.push(relative(base, p).split(sep).join("/"));
  }
  return acc;
}

// ----------------------------------------------------------- 1. versions --
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const manifestPath = join(root, "mcpb", "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (!flag("--skip-build")) npm(["run", "build"]);
const serverVersion = /export const VERSION = "([^"]+)"/.exec(readFileSync(join(root, "dist", "server.js"), "utf8"))?.[1];
const versions = { "package.json": pkg.version, "dist/server.js VERSION": serverVersion, "mcpb/manifest.json": manifest.version };
if (new Set(Object.values(versions)).size !== 1) throw new Error(`version mismatch: ${JSON.stringify(versions)}`);
const v = pkg.version;
say(`benchtop-mcp ${v}: release artifacts in ${out}`);
// Remove only this script's own outputs: --out may name a directory that holds other files (--out .).
const OWN = /^(benchtop-mcp-.+\.(tgz|mcpb)|server\.json|mcpb-(stage|verify))$/;
mkdirSync(out, { recursive: true });
for (const f of readdirSync(out)) if (OWN.test(f)) rmSync(join(out, f), { recursive: true, force: true });

// ------------------------------------------------------------ 2. npm tgz --
const packed = JSON.parse(npm(["pack", "--pack-destination", out, "--json", "--ignore-scripts"]))[0];
const tgz = join(out, packed.filename);
const tgzBytes = statSync(tgz).size;
const dry = JSON.parse(npm(["publish", "--dry-run", "--json", "--ignore-scripts", tgz]));
const dryFiles = (dry.files ?? dry[pkg.name]?.files ?? []).map((f) => f.path);
const leaked = dryFiles.filter((f) => /^(docs|test|src|scripts|examples|release|results|mcpb)\//.test(f) || /\.(gif|mp4|webm)$/.test(f));
if (dryFiles.length === 0) throw new Error("npm publish --dry-run listed no files");
if (leaked.length) throw new Error(`the npm package would include ${leaked.join(", ")}`);
say(`tgz   ${packed.filename}  ${mb(tgzBytes)}, ${dryFiles.length} files, unpacked ${mb(packed.unpackedSize)}`);
say(`      npm publish --dry-run: ok, no docs/, test/, src/ or media files (top-level: ${[...new Set(dryFiles.map((f) => f.split("/")[0]))].sort().join(", ")})`);

// ----------------------------------------------------------- 3. the mcpb --
const stage = join(out, "mcpb-stage");
const srv = join(stage, "server");
mkdirSync(srv, { recursive: true });
execFileSync("tar", ["xzf", tgz, "-C", srv, "--strip-components=1"]);
writeFileSync(join(srv, "package-lock.json"), readFileSync(join(root, "package-lock.json")));
npm(["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"], srv);
const nm = join(srv, "node_modules");
const before = walk(nm).reduce((n, f) => n + statSync(join(nm, f)).size, 0);

// three: keep only what the viewer's import graph reaches (plus what require.resolve("three") needs)
const threeDir = join(nm, "three");
const keepThree = new Set(["package.json", "LICENSE", "README.md", "build/three.cjs"]);
{
  const viewerDir = join(srv, "viewer");
  const queue = [];
  const fromBare = (spec) => (spec === "three" ? "build/three.module.js" : spec.startsWith("three/addons/") ? `examples/jsm/${spec.slice(13)}` : spec.startsWith("three/examples/") ? spec.slice(6) : null);
  const specs = (src) => [...src.matchAll(/(?:import|export)\s*(?:[^'"`;]*?\sfrom\s*)?\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
  for (const f of readdirSync(viewerDir).filter((f) => /\.(js|html)$/.test(f)))
    for (const s of specs(readFileSync(join(viewerDir, f), "utf8"))) {
      const t = fromBare(s);
      if (t) queue.push(t);
    }
  while (queue.length) {
    const f = queue.pop();
    if (keepThree.has(f)) continue;
    if (!existsSync(join(threeDir, f))) throw new Error(`viewer imports three/${f}, which is missing`);
    keepThree.add(f);
    for (const s of specs(readFileSync(join(threeDir, f), "utf8"))) {
      const t = s.startsWith(".") ? join(dirname(f), s).split(sep).join("/") : fromBare(s);
      if (t) queue.push(t);
    }
  }
  for (const f of walk(threeDir)) if (!keepThree.has(f)) rmSync(join(threeDir, f));
}
// @mujoco/mujoco: src/sim/mujoco.ts imports "@mujoco/mujoco" (exports "." -> mujoco.js + mujoco.wasm);
// the multi-threaded build in mt/ is never loaded. The verify step below runs the bundle without it.
rmSync(join(nm, "@mujoco", "mujoco", "mt"), { recursive: true, force: true });
// TypeScript sources/declarations and source maps are never loaded at run time
for (const f of walk(nm)) if (/\.([cm]?ts|map)$/.test(f)) rmSync(join(nm, f));
const after = walk(nm).reduce((n, f) => n + statSync(join(nm, f)).size, 0);

// manifest: version from package.json, tools from the server's own tools/list
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
async function connect(command, args, env = {}) {
  const transport = new StdioClientTransport({ command, args, env: { ...process.env, ...env }, stderr: "ignore" });
  const client = new Client({ name: "pack-release", version: v });
  await client.connect(transport);
  return client;
}
{
  const c = await connect(process.execPath, [join(srv, "dist", "cli.js"), "--port", "0", "--no-open"]);
  const { tools } = await c.listTools();
  await c.close();
  manifest.tools = tools.map((t) => ({ name: t.name, description: t.description.split(/(?<!\b(?:e\.g|i\.e))\.\s/)[0].replace(/\.?$/, ".") }));
  manifest.version = v;
  const text = JSON.stringify(manifest, null, 2) + "\n";
  if (text !== readFileSync(manifestPath, "utf8")) {
    writeFileSync(manifestPath, text);
    say("      updated mcpb/manifest.json (tools list from tools/list)");
  }
  writeFileSync(join(stage, "manifest.json"), text);
}

// deterministic zip: sorted paths, fixed timestamp, unix modes, no directory entries
function zip(dir) {
  const files = walk(dir).sort();
  if (files.length >= 0xffff) throw new Error("too many files for a non-zip64 archive");
  const DOS_TIME = 0;
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const rel of files) {
    const abs = join(dir, rel);
    const data = readFileSync(abs);
    const mode = statSync(abs).mode & 0o111 ? 0o100755 : 0o100644;
    const deflated = deflateRawSync(data, { level: 9 });
    const [method, body] = deflated.length < data.length ? [8, deflated] : [0, data];
    const name = Buffer.from(rel, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by: unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(mode * 0x10000, 38); // external attrs: st_mode in the high 16 bits
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  if (offset + cd.length > 0xffffffff) throw new Error("archive too large for a non-zip64 archive");
  return { buf: Buffer.concat([...locals, cd, end]), count: files.length };
}
const mcpbName = `benchtop-mcp-${v}.mcpb`;
const mcpbPath = join(out, mcpbName);
const z = zip(stage);
writeFileSync(mcpbPath, z.buf);
const mcpbSha = sha256(z.buf);
const stageBytes = walk(stage).reduce((n, f) => n + statSync(join(stage, f)).size, 0);
say(`mcpb  ${mcpbName}  ${mb(z.buf.length)}, ${z.count} files, unpacked ${mb(stageBytes)}`);
say(`      node_modules ${mb(before)} after npm ci --omit=dev -> ${mb(after)} after pruning (three: ${keepThree.size} files kept; @mujoco/mujoco/mt, *.ts, *.map dropped)`);
say(`      sha256 ${mcpbSha}`);

// ---------------------------------------------------------- 4. server.json --
const serverJson = {
  $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  name: MCP_NAME,
  title: "benchtop",
  description: "Robot-arm sandbox for AI agents: MuJoCo physics in an MCP server, live 3D viewer in the browser.",
  websiteUrl: REPO,
  repository: { url: REPO, source: "github" },
  version: v,
  packages: [
    { registryType: "npm", registryBaseUrl: "https://registry.npmjs.org", identifier: pkg.name, version: v, transport: { type: "stdio" } },
    { registryType: "mcpb", identifier: `${REPO}/releases/download/v${v}/${mcpbName}`, version: v, fileSha256: mcpbSha, transport: { type: "stdio" } },
  ],
};
if (pkg.mcpName !== MCP_NAME) throw new Error(`package.json mcpName must be ${MCP_NAME} for the registry's npm ownership check`);
if (serverJson.description.length > 100) throw new Error("server.json description is over 100 characters");
writeFileSync(join(out, "server.json"), JSON.stringify(serverJson, null, 2) + "\n");
say(`json  ${relative(root, join(out, "server.json"))} (${MCP_NAME}, npm ${pkg.name}@${v} + mcpb sha256 ${mcpbSha.slice(0, 12)}...)`);

// --------------------------------------------------------------- 5. verify --
if (!flag("--no-verify")) {
  const val = npx([MCPB_TOOL, "validate", join(stage, "manifest.json")]);
  say(`check ${MCPB_TOOL} validate: ${val.ok ? "ok" : "FAILED"} (${val.text.split("\n").at(-1)})`);
  if (!val.ok) throw new Error(val.text);
  const dir = join(out, "mcpb-verify"); // inside release/, not the (often RAM-backed) system temp dir
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try {
    const un = npx([MCPB_TOOL, "unpack", mcpbPath, dir]);
    if (!un.ok) throw new Error(`mcpb unpack failed: ${un.text}`);
    const extracted = walk(dir).length;
    const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    // start it the way the manifest says: command node, ${__dirname} = the unpacked bundle
    const args = m.server.mcp_config.args.map((a) => a.replaceAll("${__dirname}", dir));
    const tStart = performance.now();
    const c = await connect(process.execPath, args, { BENCHTOP_OPEN: "false", BENCHTOP_OUT: join(dir, "views") });
    const initMs = performance.now() - tStart;
    const { solveStack } = await import(pathToFileURL(join(root, "examples", "solve-stack.mjs")).href);
    const { score } = await solveStack(c, { seed: 1, log: () => {} });
    const res = await c.callTool({ name: "get_camera_view", arguments: { camera: "overhead", width: 320, height: 240 } });
    await c.close();
    const meta = JSON.parse(res.content.find((x) => x.type === "text").text);
    const png = Buffer.from(res.content.find((x) => x.type === "image")?.data ?? "", "base64");
    const dims = png.length > 24 ? [png.readUInt32BE(16), png.readUInt32BE(20)] : null;
    say(`check ${MCPB_TOOL} unpack: ${extracted} files; node ${relative(dir, args[0])} over stdio: initialize ${(initMs / 1000).toFixed(2)} s, stack seed 1 success=${score.success} score=${score.score}, overhead PNG ${dims?.join("x")} (${meta.rendered_by})`);
    if (!score.success || !dims || dims[0] !== 320 || dims[1] !== 240) throw new Error("the unpacked bundle failed the smoke run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
rmSync(stage, { recursive: true, force: true });
say(`done in ${((performance.now() - t0) / 1000).toFixed(1)} s. Nothing was published: see docs/features/first-start.md for the release steps.`);
