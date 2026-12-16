// Drafting-style annotations drawn on a 2D canvas over the 3D view: leader
// lines with a shelf under each callout, dimension lines with arrowheads,
// a scale bar and an axis gizmo. Shared by the live view and camera renders.
import * as THREE from "three";

const NARROW = '"Arial Narrow", "Liberation Sans Narrow", "Nimbus Sans Narrow", "Helvetica Neue", Arial, sans-serif';
const CHALK = "rgba(236, 228, 210, 0.92)";
const CHALK_DIM = "rgba(236, 228, 210, 0.55)";
const AMBER = "#f2b35b";
const v3 = new THREE.Vector3();

export function project(camera, w, h, p) {
  v3.set(p[0], p[1], p[2]).project(camera);
  if (v3.z > 1 || v3.z < -1) return null;
  return [(v3.x * 0.5 + 0.5) * w, (-v3.y * 0.5 + 0.5) * h];
}

function font(ctx, px, bold = false) {
  ctx.font = `italic ${bold ? "bold " : ""}${px}px ${NARROW}`;
}

/** Text with a dark halo so it reads on both the dark plate and bright blocks. */
function haloText(ctx, text, x, y, color = CHALK, halo = "rgba(10,9,8,0.85)") {
  ctx.lineJoin = "round";
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = halo;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function arrowhead(ctx, x, y, ang, size = 7) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(ang - 0.3), y - size * Math.sin(ang - 0.3));
  ctx.lineTo(x - size * Math.cos(ang + 0.3), y - size * Math.sin(ang + 0.3));
  ctx.closePath();
  ctx.fill();
}

/**
 * Callouts with leader + shelf. items: {anchor:[x,y], title, sub}. Greedy
 * vertical de-overlap so neighbouring labels never collide.
 */
function callouts(ctx, items, w, scale = 1) {
  const placed = [];
  const titlePx = 13.5 * scale, subPx = 11.5 * scale;
  // lowest anchors first: each later (higher) label is pushed up, so leaders never cross
  items.sort((a, b) => b.anchor[1] - a.anchor[1]);
  for (const it of items) {
    const right = it.anchor[0] < w * 0.72;
    font(ctx, titlePx, true);
    const tw = ctx.measureText(it.title).width;
    font(ctx, subPx);
    const sw = it.sub ? ctx.measureText(it.sub).width : 0;
    const shelf = Math.max(tw, sw) + 10 * scale;
    let ey = it.anchor[1] - 30 * scale;
    let ex = it.anchor[0] + (right ? 1 : -1) * 30 * scale;
    const box = () => [right ? ex : ex - shelf, ey - titlePx - 4 * scale, shelf, titlePx + subPx + 10 * scale];
    for (let guard = 0; guard < 40; guard++) {
      const b = box();
      const hit = placed.find((p) => b[0] < p[0] + p[2] && b[0] + b[2] > p[0] && b[1] < p[1] + p[3] && b[1] + b[3] > p[1]);
      if (!hit) break;
      ey = hit[1] - (titlePx + subPx + 12 * scale) + titlePx + 4 * scale;
    }
    placed.push(box());
    ctx.strokeStyle = CHALK;
    ctx.fillStyle = CHALK;
    ctx.lineWidth = 1.1 * scale;
    ctx.beginPath();
    ctx.arc(it.anchor[0], it.anchor[1], 2.4 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(it.anchor[0], it.anchor[1]);
    ctx.lineTo(ex, ey);
    ctx.lineTo(right ? ex + shelf : ex - shelf, ey);
    ctx.stroke();
    const tx = right ? ex + 5 * scale : ex - shelf + 5 * scale;
    font(ctx, titlePx, true);
    haloText(ctx, it.title, tx, ey - 4 * scale, it.color ?? CHALK);
    if (it.sub) {
      font(ctx, subPx);
      haloText(ctx, it.sub, tx, ey + subPx + 2 * scale, CHALK_DIM);
    }
  }
}

function mm(v) {
  return Math.round(v * 1000);
}

/** Positions of loose objects (top centre) from the latest frame. */
function objectItems(view, camera, w, h) {
  const items = [];
  for (const o of view.objects) {
    const p = view.geomPos(o.geom);
    if (!p) continue;
    const top = [p[0], p[1], p[2] + o.size[2] / 2];
    const a = project(camera, w, h, top);
    if (!a || a[0] < 0 || a[0] > w || a[1] < 0 || a[1] > h) continue;
    const dims = o.shape === "box" ? o.size.map(mm).join(" × ") : o.shape === "cylinder" ? `⌀${mm(o.size[0])} × ${mm(o.size[2])}` : `⌀${mm(o.size[0])}`;
    items.push({ anchor: a, title: o.id, sub: `${dims}  @ ${p[0].toFixed(3)}, ${p[1].toFixed(3)}`, held: view.held === o.id });
  }
  return items;
}

function fixtureLabels(ctx, view, camera, w, h, scale = 1) {
  font(ctx, 12 * scale);
  for (const f of view.fixtures) {
    const off = f.kind === "wall" ? f.size[2] + 0.008 : f.kind === "bin" ? f.size[2] + 0.004 : 0.001;
    // label just beyond the fixture's far edge (+X side) so it does not cover what is inside
    const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
    const edge = f.kind === "wall" ? [f.pos[0], f.pos[1], off] : [f.pos[0] + c * (f.size[0] / 2 + 0.012), f.pos[1] + s * (f.size[0] / 2 + 0.012), off];
    const a = project(camera, w, h, edge);
    if (!a) continue;
    const t = f.label ?? f.id;
    const tw = ctx.measureText(t).width;
    haloText(ctx, t, a[0] - tw / 2, a[1] - 4 * scale, f.kind === "zone" ? "#b9d0f0" : CHALK);
  }
}

/** Live view: callouts, fixture labels, tcp dimension, last target, ruler numbers. */
export function drawLive(ctx, camera, w, h, view) {
  ctx.clearRect(0, 0, w, h);
  fixtureLabels(ctx, view, camera, w, h);

  // ruler numbers engraved along the plate's front edge
  font(ctx, 11);
  for (const r of view.rulerLabels) {
    const a = project(camera, w, h, r.p);
    if (a) haloText(ctx, r.t, a[0] - ctx.measureText(r.t).width / 2, a[1] + 14, CHALK_DIM);
  }
  for (const r of view.arcLabels) {
    const a = project(camera, w, h, r.p);
    if (a) haloText(ctx, r.t, a[0] + 4, a[1] - 4, CHALK_DIM);
  }

  // last move target: dashed ring on the plate + dashed riser
  if (view.target) {
    const [x, y, z] = view.target.pos;
    const ring = [];
    for (let i = 0; i <= 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      const p = project(camera, w, h, [x + 0.012 * Math.cos(a), y + 0.012 * Math.sin(a), 0.0005]);
      if (p) ring.push(p);
    }
    const base = project(camera, w, h, [x, y, 0.0005]);
    const tip = project(camera, w, h, [x, y, z]);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = AMBER;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ring.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.stroke();
    if (base && tip) {
      ctx.beginPath();
      ctx.moveTo(base[0], base[1]);
      ctx.lineTo(tip[0], tip[1]);
      ctx.stroke();
    }
    ctx.restore();
  }

  // grasp point: crosshair + vertical dimension from the plate
  if (view.tcp) {
    const [x, y, z] = view.tcp;
    const top = project(camera, w, h, [x, y, z]);
    const bot = project(camera, w, h, [x, y, 0]);
    if (top && bot) {
      ctx.strokeStyle = AMBER;
      ctx.fillStyle = AMBER;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(top[0], top[1], 6, 0, Math.PI * 2);
      ctx.moveTo(top[0] - 10, top[1]);
      ctx.lineTo(top[0] + 10, top[1]);
      ctx.moveTo(top[0], top[1] - 10);
      ctx.lineTo(top[0], top[1] + 10);
      ctx.stroke();
      // dimension line offset to the right of the riser
      const dx = 46;
      const ang = Math.atan2(top[1] - bot[1], top[0] - bot[0]);
      ctx.strokeStyle = "rgba(242,179,91,0.75)";
      ctx.beginPath();
      ctx.moveTo(top[0] + 12, top[1]);
      ctx.lineTo(top[0] + dx + 6, top[1]);
      ctx.moveTo(bot[0] + 4, bot[1]);
      ctx.lineTo(bot[0] + dx + 6, bot[1]);
      ctx.moveTo(top[0] + dx, top[1]);
      ctx.lineTo(bot[0] + dx, bot[1]);
      ctx.stroke();
      arrowhead(ctx, top[0] + dx, top[1], ang);
      arrowhead(ctx, bot[0] + dx, bot[1], ang + Math.PI);
      font(ctx, 13, true);
      const label = `z ${mm(z)}`;
      const mx = (top[0] + bot[0]) / 2 + dx + 6, my = (top[1] + bot[1]) / 2;
      haloText(ctx, label, mx, my + 4, AMBER);
      font(ctx, 11.5);
      haloText(ctx, `jaws ${mm(view.opening)}${view.held ? ` · holding ${view.held}` : ""}`, mx, my + 19, "rgba(242,179,91,0.8)");
    }
  }

  const items = objectItems(view, camera, w, h);
  for (const it of items) if (it.held) it.color = AMBER;
  callouts(ctx, items, w);
}

/** Camera renders: ids, fixture names, scale bar (overhead), axis gizmo, footer. */
export function drawRender(ctx, camera, w, h, view, camName) {
  const scale = Math.max(0.8, Math.min(1.6, w / 640));
  fixtureLabels(ctx, view, camera, w, h, scale);
  callouts(ctx, objectItems(view, camera, w, h), w, scale);

  const pad = 14 * scale;
  ctx.lineWidth = 1.4 * scale;
  if (camName === "overhead") {
    // 50 mm bar, measured on the plate plane at the image centre
    const a = project(camera, w, h, [0.16, 0, 0]);
    const b = project(camera, w, h, [0.16, -0.05, 0]);
    if (a && b) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const x0 = w - pad - len, y0 = h - pad - 4 * scale;
      ctx.strokeStyle = CHALK;
      ctx.fillStyle = CHALK;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + len, y0);
      for (let i = 0; i <= 5; i++) {
        const t = x0 + (len * i) / 5;
        ctx.moveTo(t, y0);
        ctx.lineTo(t, y0 - (i % 5 === 0 ? 8 : 4) * scale);
      }
      ctx.stroke();
      font(ctx, 12 * scale, true);
      const cap = "50 mm on the plate";
      haloText(ctx, cap, x0 + len - ctx.measureText(cap).width, y0 - 11 * scale);
    }
  }

  // axis gizmo: world X/Y/Z directions as seen by this camera
  const cx = pad + 26 * scale, cy = h - pad - 26 * scale;
  const q = camera.quaternion.clone().invert();
  const axes = [["X", [1, 0, 0], "#e57d63"], ["Y", [0, 1, 0], "#8fcf7e"], ["Z", [0, 0, 1], "#7fa8e8"]];
  for (const [name, d, col] of axes) {
    const v = new THREE.Vector3(...d).applyQuaternion(q);
    if (Math.hypot(v.x, v.y) < 0.15) {
      ctx.fillStyle = col;
      font(ctx, 11 * scale, true);
      haloText(ctx, `${name}${v.z > 0 ? "⊙" : "⊗"}`, cx - 6 * scale, cy + 4 * scale, col);
      continue;
    }
    const ex = cx + v.x * 22 * scale, ey = cy - v.y * 22 * scale;
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    arrowhead(ctx, ex, ey, Math.atan2(ey - cy, ex - cx), 6 * scale);
    font(ctx, 11 * scale, true);
    haloText(ctx, name, ex + (v.x >= 0 ? 3 : -10) * scale, ey + (v.y >= 0 ? -3 : 11) * scale, col);
  }
  font(ctx, 11 * scale);
  haloText(ctx, `${camName} · t ${view.time.toFixed(2)} s`, pad, pad + 6 * scale, CHALK_DIM);
}
