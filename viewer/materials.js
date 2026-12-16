// Procedural surfaces for the bench scene. Everything is drawn on canvases at
// load time, so the repo ships no texture files.
import * as THREE from "three";

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasTexture(w, h, draw, repeat = [1, 1]) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = 4;
  return t;
}

/** Black granite: dark ground, grey grains, a few bright mica flecks. */
export function graniteTexture() {
  return canvasTexture(1024, 1024, (g, w, h) => {
    const r = rng(7);
    g.fillStyle = "#1b1b1d";
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) {
      const x = r() * w, y = r() * h, rad = 10 + r() * 40;
      const v = 22 + r() * 10;
      g.fillStyle = `rgba(${v},${v},${v + 2},0.35)`;
      g.beginPath();
      g.arc(x, y, rad, 0, Math.PI * 2);
      g.fill();
    }
    for (let i = 0; i < 60000; i++) {
      const x = r() * w, y = r() * h;
      const v = 40 + r() * 70;
      g.fillStyle = `rgba(${v},${v},${v + 4},${0.25 + r() * 0.5})`;
      const s = r() < 0.9 ? 1 : 2;
      g.fillRect(x, y, s, s);
    }
    for (let i = 0; i < 900; i++) {
      const v = 170 + r() * 80;
      g.fillStyle = `rgba(${v},${v},${v},${0.5 + r() * 0.5})`;
      g.fillRect(r() * w, r() * h, 1, 1);
    }
  }, [2, 2]);
}

/** Oiled oak planks for the bench top: fine straight grain along X, a seam every plank. */
export function oakTexture() {
  // 1024 px = 0.4 m in both directions; planks are 128 px (5 cm) wide
  return canvasTexture(1024, 1024, (g, w, h) => {
    const r = rng(11);
    g.fillStyle = "#5e3f24";
    g.fillRect(0, 0, w, h);
    const plank = 128;
    for (let p = 0; p < h / plank; p++) {
      const tone = 0.85 + r() * 0.3;
      g.fillStyle = `rgba(${Math.round(104 * tone)},${Math.round(70 * tone)},${Math.round(40 * tone)},0.55)`;
      g.fillRect(0, p * plank, w, plank);
      for (let i = 0; i < 70; i++) {
        const y0 = p * plank + 4 + r() * (plank - 8);
        const amp = 0.5 + r() * 2.2, freq = 0.004 + r() * 0.01, ph = r() * 6.28;
        const dark = r() < 0.65;
        g.strokeStyle = dark ? `rgba(40,24,11,${0.15 + r() * 0.3})` : `rgba(160,112,66,${0.08 + r() * 0.18})`;
        g.lineWidth = 0.4 + r() * 1.3;
        g.beginPath();
        for (let x = 0; x <= w; x += 8) {
          const y = y0 + amp * Math.sin(x * freq + ph);
          x === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
        }
        g.stroke();
      }
      g.fillStyle = "rgba(18,10,4,0.75)";
      g.fillRect(0, p * plank, w, 2);
    }
  }, [4, 3.5]);
}

export function makeMaterials() {
  const granite = graniteTexture();
  return {
    plateTop: new THREE.MeshStandardMaterial({ map: granite, roughness: 0.58, metalness: 0.0 }),
    plateSide: new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: 0.7 }),
    oak: new THREE.MeshStandardMaterial({ map: oakTexture(), roughness: 0.62 }),
    plastic: new THREE.MeshStandardMaterial({ color: 0xe9e4d8, roughness: 0.52, metalness: 0.0, flatShading: true }),
    servo: new THREE.MeshStandardMaterial({ color: 0x1d1d20, roughness: 0.38, metalness: 0.15, flatShading: true }),
    layoutBlue: new THREE.MeshStandardMaterial({ color: 0x1f4f9a, roughness: 0.42, metalness: 0.0, transparent: true, opacity: 0.88 }),
    brass: new THREE.MeshStandardMaterial({ color: 0xb58b3c, roughness: 0.3, metalness: 0.85 }),
    scribe: new THREE.LineBasicMaterial({ color: 0xcfc8b6, transparent: true, opacity: 0.5 }),
    scribeBright: new THREE.LineBasicMaterial({ color: 0xe6edf7, transparent: true, opacity: 0.85 }),
  };
}

/** Painted / anodised material from an MJCF rgba. */
export function paintMaterial(rgba, kind) {
  const c = new THREE.Color().setRGB(rgba[0], rgba[1], rgba[2], THREE.SRGBColorSpace);
  if (kind === "bin") return new THREE.MeshStandardMaterial({ color: c, roughness: 0.35, metalness: 0.55 });
  return new THREE.MeshStandardMaterial({ color: c, roughness: 0.55, metalness: 0.0 });
}
