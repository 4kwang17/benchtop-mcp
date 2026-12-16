// benchtop viewer: mirrors the MCP server's MuJoCo world over a WebSocket.
// Live mode shows the bench, the lab notebook and annotations; ?render=1 is
// the hidden page the server uses for get_camera_view when no tab is open.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { makeMaterials, paintMaterial } from "./materials.js";
import { drawLive, drawRender } from "./annotate.js";

const RENDER = new URLSearchParams(location.search).has("render");
if (RENDER) document.body.classList.add("render");

const $ = (id) => document.getElementById(id);
const glCanvas = $("gl");
const inkCanvas = $("ink");
const ink = inkCanvas.getContext("2d");

// ------------------------------------------------------------- renderer --
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: !RENDER });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(RENDER ? 1 : Math.min(2, window.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
} catch (e) {
  console.error("WebGL unavailable", e);
}

const scene = new THREE.Scene();
scene.background = RENDER ? new THREE.Color(0x15120f) : null;
const M = makeMaterials();

// work lamp: one warm spot over the plate, a dim cool fill, a faint rim light
const lamp = new THREE.SpotLight(0xffdfae, 9, 0, 0.5, 0.85, 0);
lamp.position.set(0.3, 0.36, 0.95);
lamp.target.position.set(0.12, -0.03, 0);
lamp.castShadow = true;
lamp.shadow.mapSize.set(2048, 2048);
lamp.shadow.camera.near = 0.3;
lamp.shadow.camera.far = 2.2;
lamp.shadow.bias = -0.0004;
lamp.shadow.normalBias = 0.0015;
scene.add(lamp, lamp.target);
scene.add(new THREE.HemisphereLight(0x8496ad, 0x1c140c, 0.55));
const rim = new THREE.DirectionalLight(0x9fb4d0, 0.55);
rim.position.set(-0.8, -0.6, 0.7);
scene.add(rim);

// -------------------------------------------------------- static set dressing --
const marks = new THREE.Group(); // scribed reach arcs, ruler, origin triad
scene.add(marks);
let setBuilt = false;

function buildSet(desc) {
  if (setBuilt) return;
  setBuilt = true;
  const [cx, cy, cz] = desc.bench.center;
  const [hx, hy, hz] = desc.bench.half;
  // granite surface plate
  const plate = new THREE.Mesh(new THREE.BoxGeometry(2 * hx, 2 * hy, 2 * hz), [M.plateSide, M.plateSide, M.plateSide, M.plateSide, M.plateTop, M.plateSide]);
  plate.position.set(cx, cy, cz);
  plate.receiveShadow = true;
  scene.add(plate);
  // oak bench under it
  const bench = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.4, 0.05), M.oak);
  bench.position.set(cx + 0.12, cy, cz - hz - 0.025);
  bench.receiveShadow = true;
  scene.add(bench);

  // scribed reach arcs at the plate (top-down workspace)
  const ws = desc.workspace;
  const low = ws.samples.find((s) => s.z >= 0.015) ?? ws.samples[0];
  const yr = (ws.yawRange * Math.PI) / 180;
  for (const r of [low.rmin, low.rmax]) {
    const pts = [];
    for (let i = 0; i <= 96; i++) {
      const a = -yr + (2 * yr * i) / 96;
      pts.push(new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), 0.0004));
    }
    marks.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), M.scribe));
  }
  view.arcLabels = [
    { p: [low.rmax * Math.cos(-0.95), low.rmax * Math.sin(-0.95), 0], t: `R ${Math.round(low.rmax * 1000)} reach` },
    { p: [low.rmin * Math.cos(-1.5), low.rmin * Math.sin(-1.5), 0], t: `R ${Math.round(low.rmin * 1000)}` },
  ];
  // ruler engraved along the front edge
  const xr = cx + hx - 0.01;
  const seg = [];
  for (let i = -32; i <= 32; i++) {
    const y = i / 100;
    const len = i % 10 === 0 ? 0.014 : i % 5 === 0 ? 0.009 : 0.005;
    seg.push(new THREE.Vector3(xr, y, 0.0004), new THREE.Vector3(xr - len, y, 0.0004));
  }
  seg.push(new THREE.Vector3(xr, -0.32, 0.0004), new THREE.Vector3(xr, 0.32, 0.0004));
  marks.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(seg), M.scribe));
  view.rulerLabels = [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3].map((y) => ({ p: [xr - 0.016, y, 0], t: `${Math.round(y * 1000)}` }));
  // origin triad
  const tri = [new THREE.Vector3(0, 0, 0.0004), new THREE.Vector3(0.05, 0, 0.0004), new THREE.Vector3(0, 0, 0.0004), new THREE.Vector3(0, 0.05, 0.0004)];
  marks.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(tri), M.scribeBright));
}

// ------------------------------------------------------------- dynamic --
const view = {
  desc: null,
  version: -1,
  geoms: new Map(), // geom index -> Object3D
  objects: [], // {id, shape, size, geom}
  fixtures: [],
  xpos: null,
  xmat: null,
  campos: null,
  cammat: null,
  tcp: null,
  opening: 0,
  time: 0,
  held: null,
  target: null,
  rulerLabels: [],
  arcLabels: [],
  geomPos(g) {
    if (!this.xpos || g == null || 3 * g + 2 >= this.xpos.length) return null;
    return [this.xpos[3 * g], this.xpos[3 * g + 1], this.xpos[3 * g + 2]];
  },
};

let meshGeoms = null;
const meshesReady = fetch("/meshes.bin")
  .then((r) => r.arrayBuffer())
  .then((buf) => {
    const head = new Uint32Array(buf, 0, 1);
    const n = head[0];
    const counts = new Uint32Array(buf, 4, 2 * n);
    let off = 4 * (1 + 2 * n);
    meshGeoms = [];
    for (let i = 0; i < n; i++) {
      const nv = counts[2 * i], nf = counts[2 * i + 1];
      const verts = new Float32Array(buf, off, 3 * nv);
      off += 12 * nv;
      const faces = new Uint32Array(buf, off, 3 * nf);
      off += 12 * nf;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(verts.slice(), 3));
      g.setIndex(new THREE.BufferAttribute(faces.slice(), 1));
      const flat = g.toNonIndexed();
      flat.computeVertexNormals();
      meshGeoms.push(flat);
    }
  });

function geomObject(g) {
  const s = g.size;
  let mesh;
  if (g.role === "robot") {
    if (g.mesh < 0 || !meshGeoms) return null;
    const dark = g.rgba[0] < 0.5;
    mesh = new THREE.Mesh(meshGeoms[g.mesh], dark ? M.servo : M.plastic);
  } else if (g.role === "object") {
    const mat = paintMaterial(g.rgba, "object");
    if (g.type === "box") mesh = new THREE.Mesh(new RoundedBoxGeometry(2 * s[0], 2 * s[1], 2 * s[2], 3, Math.min(0.0018, s[0] * 0.2)), mat);
    else if (g.type === "cylinder") mesh = new THREE.Mesh(new THREE.CylinderGeometry(s[0], s[0], 2 * s[1], 40).rotateX(Math.PI / 2), mat);
    else mesh = new THREE.Mesh(new THREE.SphereGeometry(s[0], 40, 24), mat);
  } else if (g.role === "fixture") {
    const box = new THREE.BoxGeometry(2 * s[0], 2 * s[1], 2 * s[2]);
    if (g.name.startsWith("zone_")) {
      mesh = new THREE.Mesh(box, M.layoutBlue);
      // scribed outline 5 mm inside the painted edge
      const ix = s[0] - 0.005, iy = s[1] - 0.005;
      const pts = [[-ix, -iy], [ix, -iy], [ix, iy], [-ix, iy], [-ix, -iy]].map(([x, y]) => new THREE.Vector3(x, y, s[2] + 0.0002));
      mesh.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), M.scribeBright));
    } else if (g.name.startsWith("wall_")) mesh = new THREE.Mesh(box, M.brass);
    else mesh = new THREE.Mesh(box, paintMaterial(g.rgba, "bin"));
  } else return null;
  mesh.castShadow = g.role !== "fixture" || !g.name.startsWith("zone_");
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = true;
  return mesh;
}

function applyScene(desc) {
  buildSet(desc);
  for (const o of view.geoms.values()) scene.remove(o);
  view.geoms.clear();
  view.desc = desc;
  view.version = desc.version;
  for (const g of desc.geoms) {
    const obj = geomObject(g);
    if (!obj) continue;
    view.geoms.set(g.index, obj);
    scene.add(obj);
  }
  view.objects = desc.objects.map((o) => ({ ...o, geom: desc.geoms.find((g) => g.name === `obj_${o.id}`)?.index }));
  view.fixtures = desc.fixtures;
  $("tb-seed") && ($("tb-seed").textContent = String(desc.seed ?? 0));
  applyPoses();
}

const m4 = new THREE.Matrix4();
function applyPoses() {
  if (!view.xpos) return;
  for (const [g, obj] of view.geoms) {
    if (3 * g + 2 >= view.xpos.length) continue;
    obj.position.set(view.xpos[3 * g], view.xpos[3 * g + 1], view.xpos[3 * g + 2]);
    const r = view.xmat.subarray(9 * g, 9 * g + 9);
    m4.set(r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, 0, 0, 0, 1);
    obj.quaternion.setFromRotationMatrix(m4);
  }
}

function onFrame(buf) {
  const f = new Float32Array(buf);
  const version = f[0];
  const n = f[2];
  const c = f[7];
  view.time = f[1];
  view.tcp = [f[3], f[4], f[5]];
  view.opening = f[6];
  view.xpos = f.subarray(8, 8 + 3 * n);
  view.xmat = f.subarray(8 + 3 * n, 8 + 12 * n);
  view.campos = f.subarray(8 + 12 * n, 8 + 12 * n + 3 * c);
  view.cammat = f.subarray(8 + 12 * n + 3 * c, 8 + 12 * n + 12 * c);
  if (version !== view.version) return; // a fresh scene message is on its way
  applyPoses();
  dirty = true;
  window.__benchtop = { ready: true, time: view.time };
}

// --------------------------------------------------------- live camera --
const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 12);
camera.up.set(0, 0, 1);
const HOME_CAM = [0.64, -0.49, 0.45];
camera.position.set(...HOME_CAM);
const controls = RENDER ? null : new OrbitControls(camera, glCanvas);
if (controls) {
  controls.target.set(0.12, 0.0, 0.04);
  controls.enableDamping = true;
  controls.minDistance = 0.2;
  controls.maxDistance = 2.5;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.update();
  controls.addEventListener("change", () => (dirty = true));
}
let viewMode = "bench";
const VIEWS = { 0: "bench", 1: "overhead", 2: "front", 3: "wrist" };

function setCameraFromMujoco(cam, name) {
  const desc = view.desc;
  if (!desc) return false;
  const info = desc.cameras.find((c) => c.name === name);
  if (!info) return false;
  let pos = info.pos, mat = info.mat;
  if (view.campos && info.index >= 0 && 3 * info.index + 2 < view.campos.length) {
    pos = Array.from(view.campos.subarray(3 * info.index, 3 * info.index + 3));
    mat = Array.from(view.cammat.subarray(9 * info.index, 9 * info.index + 9));
  }
  cam.position.set(pos[0], pos[1], pos[2]);
  m4.set(mat[0], mat[1], mat[2], 0, mat[3], mat[4], mat[5], 0, mat[6], mat[7], mat[8], 0, 0, 0, 0, 1);
  cam.quaternion.setFromRotationMatrix(m4);
  cam.fov = info.fovy;
  cam.updateProjectionMatrix();
  return true;
}

if (!RENDER) {
  window.addEventListener("keydown", (e) => {
    if (!(e.key in VIEWS)) return;
    viewMode = VIEWS[e.key];
    if (viewMode === "bench") {
      camera.fov = 34;
      camera.position.set(...HOME_CAM);
      camera.up.set(0, 0, 1);
      controls.target.set(0.12, 0.0, 0.04);
      controls.update();
    }
    controls.enabled = viewMode === "bench";
    $("tb-view").textContent = viewMode;
    dirty = true;
  });
}

// --------------------------------------------------------------- render --
let dirty = true;
let lastW = 0, lastH = 0;

function resize() {
  const stage = $("stage");
  const w = stage.clientWidth, h = stage.clientHeight;
  if (w === lastW && h === lastH) return;
  lastW = w;
  lastH = h;
  renderer.setSize(w, h, false);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  inkCanvas.width = Math.round(w * dpr);
  inkCanvas.height = Math.round(h * dpr);
  ink.setTransform(dpr, 0, 0, dpr, 0, 0);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  dirty = true;
}

function loop() {
  requestAnimationFrame(loop);
  if (!renderer) return;
  resize();
  controls?.update();
  if (viewMode !== "bench") {
    setCameraFromMujoco(camera, viewMode);
    camera.aspect = lastW / lastH;
    camera.updateProjectionMatrix();
  }
  if (!dirty && viewMode !== "wrist") return;
  dirty = false;
  renderer.render(scene, camera);
  drawLive(ink, camera, lastW, lastH, view);
  $("tb-time").textContent = `${view.time.toFixed(2)} s`;
  $("tb-grip").textContent = view.held ? `holding ${view.held}` : `open ${Math.round(view.opening * 1000)} mm`;
}

async function renderCamera(req) {
  await meshesReady;
  const { width: w, height: h } = req;
  const cam = new THREE.PerspectiveCamera(req.camera.fovy, w / h, 0.004, 12);
  cam.position.set(...req.camera.pos);
  const r = req.camera.mat;
  m4.set(r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, 0, 0, 0, 1);
  cam.quaternion.setFromRotationMatrix(m4);
  cam.updateMatrixWorld();
  const prev = renderer.getSize(new THREE.Vector2());
  const prevPR = renderer.getPixelRatio();
  const prevBg = scene.background;
  marks.visible = !!req.annotate;
  scene.background = new THREE.Color(0x15120f);
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  renderer.render(scene, cam);
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d");
  ctx.drawImage(renderer.domElement, 0, 0, w, h);
  if (req.annotate) drawRender(ctx, cam, w, h, view, req.camera.name);
  const png = out.toDataURL("image/png");
  scene.background = prevBg;
  marks.visible = true;
  renderer.setPixelRatio(prevPR);
  renderer.setSize(prev.x, prev.y, false);
  dirty = true;
  return png;
}

// ------------------------------------------------------------- notebook --
const entries = $("entries");
function addEntry(e, fresh) {
  $("empty").hidden = true;
  const li = document.createElement("li");
  li.className = (e.ok ? "ok" : "err") + (fresh ? " fresh" : "");
  const head = document.createElement("div");
  head.className = "head";
  const no = document.createElement("span");
  no.className = "no";
  no.textContent = `No. ${e.n}`;
  head.append(no, `t = ${Number(e.t).toFixed(2)} s · ${new Date(e.wall).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`);
  const call = document.createElement("div");
  call.className = "call";
  const b = document.createElement("b");
  b.textContent = e.tool;
  call.append(b, `(${e.args})`);
  const res = document.createElement("div");
  res.className = "res";
  res.textContent = `${e.ok ? "✓" : "✗"} ${e.summary}`;
  li.append(head, call, res);
  entries.append(li);
  while (entries.children.length > 200) entries.firstChild.remove();
  const nb = $("notebook");
  nb.scrollTop = nb.scrollHeight;
}

function applyMeta(m) {
  view.held = m.held ?? null;
  view.target = m.target ?? null;
  if (RENDER) return;
  const obj = $("objective");
  if (m.task) {
    obj.hidden = false;
    $("objective-text").textContent = m.task.instruction;
    $("tb-task").textContent = m.task.id;
  } else if ("task" in m) {
    obj.hidden = true;
    $("tb-task").textContent = "none";
  }
  dirty = true;
}

if (!RENDER) {
  const d = new Date();
  $("date").textContent = d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

// ------------------------------------------------------------ websocket --
function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: "hello", role: RENDER ? "renderer" : "viewer", webgl: !!renderer }));
    if (!RENDER) {
      $("tb-link").textContent = "live";
      $("tb-link").className = "v";
    }
  };
  ws.onmessage = async (ev) => {
    if (ev.data instanceof ArrayBuffer) return onFrame(ev.data);
    const msg = JSON.parse(ev.data);
    if (msg.type === "scene") {
      await meshesReady;
      applyScene(msg.scene);
      if (!RENDER) $("seedline").textContent = `seed ${msg.scene.seed ?? 0}`;
    } else if (msg.type === "log") addEntry(msg.entry, true);
    else if (msg.type === "log_replay") {
      entries.replaceChildren();
      msg.entries.forEach((e) => addEntry(e, false));
    } else if (msg.type === "meta") applyMeta(msg);
    else if (msg.type === "render") {
      try {
        const png = await renderCamera(msg);
        ws.send(JSON.stringify({ type: "render_result", id: msg.id, png }));
      } catch (e) {
        ws.send(JSON.stringify({ type: "render_result", id: msg.id, error: String(e?.message ?? e) }));
      }
    }
  };
  ws.onclose = () => {
    if (!RENDER) {
      $("tb-link").textContent = "lost, retrying";
      $("tb-link").className = "v lost";
    }
    setTimeout(connect, 1500);
  };
}

if (renderer) {
  if (RENDER) {
    renderer.setSize(320, 240, false);
  } else {
    requestAnimationFrame(loop);
  }
}
connect();
