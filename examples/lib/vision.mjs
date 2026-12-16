// Pixels-to-plate helpers for the camera-only stack example: a pinhole camera
// built from the model start_task publishes, background subtraction, connected
// components, hue, and a minimum-area rectangle. No dependencies.

/**
 * Pinhole camera from a start_task `cameras.<name>` entry, for a width x height image.
 * xmat is row-major with the camera x (image right), y (image up), z axes as columns.
 */
export function pinhole(cam, width, height) {
  const R = cam.xmat, C = cam.pos;
  const f = height / 2 / Math.tan((cam.fovy_deg * Math.PI) / 360);
  return {
    f,
    /** world point -> continuous pixel (u, v) from the top-left corner */
    project(p) {
      const d = [p[0] - C[0], p[1] - C[1], p[2] - C[2]];
      const xc = R[0] * d[0] + R[3] * d[1] + R[6] * d[2];
      const yc = R[1] * d[0] + R[4] * d[1] + R[7] * d[2];
      const zc = R[2] * d[0] + R[5] * d[1] + R[8] * d[2];
      return [width / 2 + (f * xc) / -zc, height / 2 - (f * yc) / -zc];
    },
    /** pixel (u, v) -> the world point where its ray meets the plane z = zPlane */
    toPlane(u, v, zPlane) {
      const xc = (u - width / 2) / f, yc = -(v - height / 2) / f; // camera-frame direction with zc = -1
      const dir = [R[0] * xc + R[1] * yc - R[2], R[3] * xc + R[4] * yc - R[5], R[6] * xc + R[7] * yc - R[8]];
      const t = (zPlane - C[2]) / dir[2];
      return [C[0] + t * dir[0], C[1] + t * dir[1]];
    },
  };
}

/** RGB (0-255) -> [hue deg, saturation 0-1, value 0-1] */
export function hsv(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, mx === 0 ? 0 : d / mx, mx / 255];
}

export const hueDistance = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/**
 * Foreground mask: pixels that differ from the empty-plate reference by at
 * least `diff` (max channel, 0-255) and are not shadow. A shadow pixel is no
 * brighter than the reference in any channel and keeps its colour balance
 * (chromaticity within `chroma`), or is nearly black.
 */
export function foreground(img, ref, { diff = 40, chroma = 0.1, black = 24 } = {}) {
  const n = img.width * img.height, m = new Uint8Array(n);
  const a = img.data, b = ref.data;
  for (let i = 0; i < n; i++) {
    const k = 4 * i;
    const r = a[k], g = a[k + 1], bl = a[k + 2], R = b[k], G = b[k + 1], B = b[k + 2];
    if (Math.max(Math.abs(r - R), Math.abs(g - G), Math.abs(bl - B)) < diff) continue;
    if (Math.max(r, g, bl) < black) continue;
    const darker = r <= R + 4 && g <= G + 4 && bl <= B + 4;
    if (darker) {
      const s = r + g + bl, S = R + G + B;
      const d = Math.abs(r / s - R / S) + Math.abs(g / s - G / S) + Math.abs(bl / s - B / S);
      if (d < chroma) continue;
    }
    m[i] = 1;
  }
  return m;
}

/** 8-connected components of a mask; each with its pixel indices, largest first. */
export function components(mask, width, height, minArea = 20) {
  const label = new Int32Array(mask.length).fill(-1);
  const out = [];
  const stack = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || label[s] >= 0) continue;
    const id = out.length, pixels = [];
    label[s] = id;
    stack.push(s);
    while (stack.length) {
      const p = stack.pop();
      pixels.push(p);
      const x = p % width, y = (p - x) / width;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const q = ny * width + nx;
        if (mask[q] && label[q] < 0) {
          label[q] = id;
          stack.push(q);
        }
      }
    }
    out.push({ pixels });
  }
  return out.filter((c) => c.pixels.length >= minArea).sort((a, b) => b.pixels.length - a.pixels.length);
}

/** Circular mean hue of a component's pixels. */
export function meanHue(img, pixels) {
  let sx = 0, sy = 0;
  for (const p of pixels) {
    const [h, s] = hsv(img.data[4 * p], img.data[4 * p + 1], img.data[4 * p + 2]);
    sx += s * Math.cos((h * Math.PI) / 180);
    sy += s * Math.sin((h * Math.PI) / 180);
  }
  const h = (Math.atan2(sy, sx) * 180) / Math.PI;
  return h < 0 ? h + 360 : h;
}

function hull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Minimum-area enclosing rectangle of 2-D points (rotating the hull edges).
 * Returns the two unit axes and the point extents along each.
 */
export function minAreaRect(points) {
  const h = hull(points);
  let best = null;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-12) continue;
    const e1 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], e2 = [-e1[1], e1[0]];
    let lo1 = Infinity, hi1 = -Infinity, lo2 = Infinity, hi2 = -Infinity;
    for (const q of h) {
      const s = q[0] * e1[0] + q[1] * e1[1], t = q[0] * e2[0] + q[1] * e2[1];
      lo1 = Math.min(lo1, s); hi1 = Math.max(hi1, s); lo2 = Math.min(lo2, t); hi2 = Math.max(hi2, t);
    }
    const area = (hi1 - lo1) * (hi2 - lo2);
    if (!best || area < best.area) best = { area, axes: [e1, e2], lo: [lo1, lo2], hi: [hi1, hi2] };
  }
  return best;
}
