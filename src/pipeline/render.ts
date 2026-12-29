import { linearToSrgb } from "./image";
import type { RgbImage, Vec3 } from "./types";
import { clockLight, normalize } from "./lights";

export interface SurfaceModel {
  width: number;
  height: number;
  z: Float32Array;
  albedo: Float32Array;
  /** Optional printed mark that changes albedo only. */
}

export interface RenderedSet {
  images: RgbImage[];
  lights: Vec3[];
  truthNormals: { nx: Float32Array; ny: Float32Array; nz: Float32Array };
  model: SurfaceModel;
}

export function normalsFromHeight(z: Float32Array, width: number, height: number): { nx: Float32Array; ny: Float32Array; nz: Float32Array } {
  const nx = new Float32Array(width * height);
  const ny = new Float32Array(width * height);
  const nz = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const xl = Math.max(0, x - 1);
      const xr = Math.min(width - 1, x + 1);
      const yu = Math.max(0, y - 1);
      const yd = Math.min(height - 1, y + 1);
      const dzdx = (z[y * width + xr] - z[y * width + xl]) / (xr - xl || 1);
      const dzdy = (z[yd * width + x] - z[yu * width + x]) / (yd - yu || 1);
      const n = normalize([-dzdx, -dzdy, 1]);
      const i = y * width + x;
      nx[i] = n[0];
      ny[i] = n[1];
      nz[i] = n[2];
    }
  }
  return { nx, ny, nz };
}

export function renderLambertian(
  model: SurfaceModel,
  lights: Vec3[],
  options?: { noise?: number; specular?: number; seed?: number; encodeSrgb?: boolean },
): RenderedSet {
  const { width, height, z, albedo } = model;
  const nrm = normalsFromHeight(z, width, height);
  const noise = options?.noise ?? 0;
  const specular = options?.specular ?? 0;
  let seed = options?.seed ?? 1;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const images: RgbImage[] = lights.map((light) => {
    const data = new Float32Array(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const ndotl = Math.max(0, nrm.nx[i] * light[0] + nrm.ny[i] * light[1] + nrm.nz[i] * light[2]);
        let shade = albedo[i] * ndotl;
        if (specular > 0) {
          // Blinn-Phong, view = +Z
          const hx = light[0];
          const hy = light[1];
          const hz = light[2] + 1;
          const hn = Math.hypot(hx, hy, hz) || 1;
          const ndoth = Math.max(0, (nrm.nx[i] * hx + nrm.ny[i] * hy + nrm.nz[i] * hz) / hn);
          shade += specular * ndoth ** 40;
        }
        shade += (rand() - 0.5) * noise;
        shade = Math.max(0, Math.min(1, shade));
        const p = i * 3;
        data[p] = shade;
        data[p + 1] = shade * 0.98;
        data[p + 2] = shade * 0.94;
      }
    }
    return { width, height, data };
  });
  return { images, lights, truthNormals: nrm, model };
}

export function encodeSrgbRgb(img: RgbImage): Uint8ClampedArray {
  const out = new Uint8ClampedArray(img.width * img.height * 4);
  for (let i = 0, p = 0; i < img.width * img.height; i++, p += 3) {
    out[i * 4] = linearToSrgb(img.data[p]);
    out[i * 4 + 1] = linearToSrgb(img.data[p + 1]);
    out[i * 4 + 2] = linearToSrgb(img.data[p + 2]);
    out[i * 4 + 3] = 255;
  }
  return out;
}

export function defaultLights(count = 8, slant = 50): Vec3[] {
  const lights: Vec3[] = [];
  for (let i = 0; i < count; i++) lights.push(clockLight((i * 12) / count, slant));
  return lights;
}

function blank(width: number, height: number, albedoValue: number): SurfaceModel {
  const z = new Float32Array(width * height);
  const albedo = new Float32Array(width * height);
  albedo.fill(albedoValue);
  // Mild grain so alignment has texture to lock onto, without creating relief.
  for (let i = 0; i < albedo.length; i++) {
    const x = i % width;
    const y = (i / width) | 0;
    albedo[i] += 0.025 * Math.sin(x * 0.37) * Math.cos(y * 0.29);
  }
  return { width, height, z, albedo };
}

function addGroove(
  model: SurfaceModel,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  depth: number,
  sigma: number,
): void {
  const { width, height, z } = model;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (len * len)));
      const px = x0 + t * dx;
      const py = y0 + t * dy;
      const d = Math.hypot(x - px, y - py);
      z[y * width + x] -= depth * Math.exp(-(d * d) / (2 * sigma * sigma));
    }
  }
}

function addBowl(model: SurfaceModel, cx: number, cy: number, radius: number, depth: number): void {
  const { width, height, z } = model;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.hypot(x - cx, y - cy) / radius;
      if (d < 1.6) z[y * width + x] -= depth * Math.exp(-(d * d) * 1.6);
    }
  }
}

function gentleForm(model: SurfaceModel): void {
  const { width, height, z } = model;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x / width) * 2 - 1;
      const v = (y / height) * 2 - 1;
      z[y * width + x] += 1.4 * (1 - 0.35 * u * u - 0.25 * v * v) + 0.15 * u;
    }
  }
}

export function makeSmoothPlate(size = 96): SurfaceModel {
  const model = blank(size, size, 0.62);
  gentleForm(model);
  return model;
}

function sx(size: number, x: number): number {
  return (x / 160) * size;
}

export function makeDefectPlate(size = 160): SurfaceModel {
  const model = blank(size, size, 0.58);
  gentleForm(model);
  addGroove(model, sx(size, 28), sx(size, 46), sx(size, 118), sx(size, 62), 2.4, Math.max(1.2, size / 94));
  addBowl(model, sx(size, 124), sx(size, 112), sx(size, 5.5), 2.6);
  addBowl(model, sx(size, 52), sx(size, 118), sx(size, 16), 1.7);
  // Printed mark: albedo only, no height change.
  for (let y = Math.round(sx(size, 18)); y < sx(size, 30); y++) {
    for (let x = Math.round(sx(size, 18)); x < sx(size, 70); x++) model.albedo[y * size + x] = 0.28;
  }
  return model;
}

export function makeGoldenPlate(size = 160): SurfaceModel {
  const model = blank(size, size, 0.58);
  gentleForm(model);
  // Shared tooling mark present on the good part too.
  addGroove(model, sx(size, 20), sx(size, 140), sx(size, 70), sx(size, 146), 0.7, 1.4);
  return model;
}

export function makeCandidatePlate(size = 160): SurfaceModel {
  const model = makeGoldenPlate(size);
  addGroove(model, sx(size, 40), sx(size, 50), sx(size, 130), sx(size, 78), 2.2, 1.6);
  addBowl(model, sx(size, 110), sx(size, 120), sx(size, 7), 2.3);
  return model;
}

export function makeBeforePlate(size = 160): SurfaceModel {
  const model = blank(size, size, 0.6);
  gentleForm(model);
  addGroove(model, sx(size, 36), sx(size, 70), sx(size, 100), sx(size, 84), 1.5, 1.5);
  addBowl(model, sx(size, 120), sx(size, 50), sx(size, 5), 1.8);
  return model;
}

export function makeAfterPlate(size = 160): SurfaceModel {
  const model = makeBeforePlate(size);
  addGroove(model, sx(size, 36), sx(size, 70), sx(size, 128), sx(size, 92), 2.3, 1.7);
  addBowl(model, sx(size, 70), sx(size, 120), sx(size, 15), 2.0);
  return model;
}

export function makeSphereScene(size = 160): { model: SurfaceModel; sphere: { cx: number; cy: number; radius: number } } {
  const model = makeDefectPlate(size);
  const cx = size * 0.82;
  const cy = size * 0.18;
  const radius = size * 0.11;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - cx) / radius;
      const dy = (y - cy) / radius;
      const rr = dx * dx + dy * dy;
      if (rr <= 1) {
        const nz = Math.sqrt(1 - rr);
        model.z[y * size + x] = 8 + nz * radius;
        model.albedo[y * size + x] = 0.75;
      }
    }
  }
  return { model, sphere: { cx, cy, radius } };
}
