import { solve3 } from "./lights";
import type { GrayImage, LightEstimate, RgbImage, Vec3 } from "./types";

export interface StereoMaps {
  nx: Float32Array;
  ny: Float32Array;
  nz: Float32Array;
  albedo: Float32Array;
  albedoRgb: Float32Array;
  confidence: Float32Array;
  specularFraction: number;
  shadowFraction: number;
}

export interface StereoOptions {
  /** Per-light direction at each pixel. Used for nearby lamps. */
  lightFields?: Vec3[][];
}

export function photometricStereo(
  grays: GrayImage[],
  rgbs: RgbImage[],
  lights: LightEstimate[],
  options: StereoOptions = {},
): StereoMaps {
  const { width, height } = grays[0];
  const n = width * height;
  const nx = new Float32Array(n);
  const ny = new Float32Array(n);
  const nz = new Float32Array(n);
  const albedo = new Float32Array(n);
  const albedoRgb = new Float32Array(n * 3);
  const confidence = new Float32Array(n);
  let specularHits = 0;
  let shadowHits = 0;
  let observations = 0;

  for (let i = 0; i < n; i++) {
    const obs: Obs[] = [];
    let maxI = 0;
    for (let k = 0; k < grays.length; k++) {
      const I = grays[k].data[i];
      maxI = Math.max(maxI, I);
      const direction = options.lightFields?.[k]?.[i] ?? lights[k].direction;
      const p = i * 3;
      const r = rgbs[k].data[p];
      const gch = rgbs[k].data[p + 1];
      const b = rgbs[k].data[p + 2];
      const hi = Math.max(r, gch, b);
      const lo = Math.min(r, gch, b);
      const sat = hi > 1e-4 ? (hi - lo) / hi : 0;
      obs.push({ I, direction, intensity: lights[k].intensity, clipped: I > 0.97, sat, k });
    }
    const median = medianOf(obs.map((o) => o.I));
    const kept: Obs[] = [];
    for (const o of obs) {
      observations++;
      const shadow = o.I < Math.max(0.012, median * 0.26) && o.I < maxI * 0.42;
      // Moderate gloss is handled later by residual rejection. Only hard glare
      // and clipped readings are dropped before the first solve.
      const glare = o.clipped || (o.I > median * 2.15 && o.I > 0.72);
      const paleHighlight = o.sat < 0.08 && o.I > median * 1.55 && o.I > 0.62;
      if (shadow) shadowHits++;
      if (glare || paleHighlight) specularHits++;
      if (!shadow && !glare && !paleHighlight) kept.push(o);
    }
    let use = kept.length >= 3 ? kept : obs.filter((o) => o.I > 0.01);
    if (use.length < 3) {
      nx[i] = 0; ny[i] = 0; nz[i] = 1; albedo[i] = median; confidence[i] = 0;
      continue;
    }
    let g = solveWeighted(use);
    // Two residual passes. A positive residual brighter than the Lambertian
    // prediction is treated as moderate gloss and removed if three lights remain.
    for (let pass = 0; pass < 2 && use.length >= 4; pass++) {
      const rho = Math.hypot(g[0], g[1], g[2]) || 1;
      let worst = -1;
      let worstScore = 0;
      for (let k = 0; k < use.length; k++) {
        const pred = g[0] * use[k].direction[0] + g[1] * use[k].direction[1] + g[2] * use[k].direction[2];
        const residual = (use[k].I - pred) / rho;
        const specular = residual > 0.08 && use[k].I > median;
        const score = specular ? residual : Math.abs(residual) > 0.16 ? Math.abs(residual) : 0;
        if (score > worstScore) {
          worstScore = score;
          worst = k;
        }
      }
      if (worst < 0) break;
      const trimmed = use.filter((_, k) => k !== worst);
      if (trimmed.length < 3) break;
      use = trimmed;
      g = solveWeighted(use);
      specularHits++;
    }
    let rho = Math.hypot(g[0], g[1], g[2]);
    if (rho < 1e-5) {
      nx[i] = 0; ny[i] = 0; nz[i] = 1; albedo[i] = 0; confidence[i] = 0;
      continue;
    }
    let nnx = g[0] / rho;
    let nny = g[1] / rho;
    let nnz = g[2] / rho;
    if (nnz < 0) {
      nnx = -nnx; nny = -nny; nnz = -nnz;
    }
    nx[i] = nnx; ny[i] = nny; nz[i] = nnz;
    albedo[i] = rho;
    confidence[i] = Math.min(1, use.length / grays.length);
    let bestK = use[0].k;
    let bestD = Infinity;
    for (const o of use) {
      const d = Math.abs(o.I - median);
      if (d < bestD) {
        bestD = d;
        bestK = o.k;
      }
    }
    const scale = median > 1e-4 ? rho / Math.max(median, 1e-4) : 1;
    const p = i * 3;
    albedoRgb[p] = Math.min(1.5, rgbs[bestK].data[p] * scale);
    albedoRgb[p + 1] = Math.min(1.5, rgbs[bestK].data[p + 1] * scale);
    albedoRgb[p + 2] = Math.min(1.5, rgbs[bestK].data[p + 2] * scale);
  }

  return {
    nx, ny, nz, albedo, albedoRgb, confidence,
    specularFraction: observations ? specularHits / observations : 0,
    shadowFraction: observations ? shadowHits / observations : 0,
  };
}

interface Obs {
  I: number;
  direction: Vec3;
  intensity: number;
  clipped: boolean;
  sat: number;
  k: number;
}

function solveWeighted(use: Obs[]): [number, number, number] {
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  let bx = 0, by = 0, bz = 0;
  for (const o of use) {
    const w = Math.max(0.15, o.intensity);
    const x = o.direction[0];
    const y = o.direction[1];
    const z = o.direction[2];
    const I = o.I / w;
    xx += x * x; xy += x * y; xz += x * z;
    yy += y * y; yz += y * z; zz += z * z;
    bx += x * I; by += y * I; bz += z * I;
  }
  return solve3([xx, xy, xz, xy, yy, yz, xz, yz, zz], [bx, by, bz]);
}

function medianOf(values: number[]): number {
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** Predict each observation from the recovered normal and report the mean absolute miss. */
export function holdoutResidual(
  grays: GrayImage[],
  lights: LightEstimate[],
  nx: Float32Array,
  ny: Float32Array,
  nz: Float32Array,
  albedo: Float32Array,
  lightFields?: Vec3[][],
): { mae: number; map: Float32Array } {
  const n = grays[0].data.length;
  const map = new Float32Array(n);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    let local = 0;
    let used = 0;
    for (let k = 0; k < grays.length; k++) {
      const dir = lightFields?.[k]?.[i] ?? lights[k].direction;
      const ndotl = nx[i] * dir[0] + ny[i] * dir[1] + nz[i] * dir[2];
      const pred = albedo[i] * Math.max(0, ndotl) * Math.max(0.15, lights[k].intensity);
      const err = Math.abs(pred - grays[k].data[i]);
      local += err;
      used++;
    }
    map[i] = used ? local / used : 0;
    if (albedo[i] > 0.02) {
      sum += map[i];
      count++;
    }
  }
  return { mae: count ? sum / count : 0, map };
}
