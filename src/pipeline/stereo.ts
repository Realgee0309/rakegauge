import { solve3 } from "./lights";
import type { GrayImage, LightEstimate, RgbImage } from "./types";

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

export function photometricStereo(
  grays: GrayImage[],
  rgbs: RgbImage[],
  lights: LightEstimate[],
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
    const obs: { I: number; l: LightEstimate; sat: boolean }[] = [];
    let maxI = 0;
    let minI = 1;
    for (let k = 0; k < grays.length; k++) {
      const I = grays[k].data[i];
      maxI = Math.max(maxI, I);
      minI = Math.min(minI, I);
      obs.push({ I, l: lights[k], sat: I > 0.97 });
    }
    const median = medianOf(obs.map((o) => o.I));
    const kept = obs.filter((o) => {
      observations++;
      const shadow = o.I < Math.max(0.015, median * 0.28) && o.I < maxI * 0.45;
      const glare = o.sat || (o.I > median * 1.85 && o.I > 0.55);
      if (shadow) shadowHits++;
      if (glare) specularHits++;
      return !shadow && !glare;
    });
    const use = kept.length >= 3 ? kept : obs.filter((o) => o.I > 0.01).slice(0, Math.max(3, kept.length));
    if (use.length < 3) {
      nx[i] = 0; ny[i] = 0; nz[i] = 1; albedo[i] = median; confidence[i] = 0;
      continue;
    }
    let g = solveWeighted(use);
    // One robust pass: drop the worst residual if enough lights remain.
    if (use.length >= 5) {
      let worst = -1;
      let worstErr = 0;
      const rho = Math.hypot(g[0], g[1], g[2]) || 1;
      for (let k = 0; k < use.length; k++) {
        const pred = g[0] * use[k].l.direction[0] + g[1] * use[k].l.direction[1] + g[2] * use[k].l.direction[2];
        const err = Math.abs(pred - use[k].I) / rho;
        if (err > worstErr) {
          worstErr = err;
          worst = k;
        }
      }
      if (worst >= 0 && worstErr > 0.12) {
        const trimmed = use.filter((_, k) => k !== worst);
        if (trimmed.length >= 3) g = solveWeighted(trimmed);
      }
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
    // Color albedo from the observation closest to the median, scaled by rho.
    let bestK = 0;
    let bestD = Infinity;
    for (let k = 0; k < grays.length; k++) {
      const d = Math.abs(grays[k].data[i] - median);
      if (d < bestD) {
        bestD = d;
        bestK = k;
      }
    }
    const scale = median > 1e-4 ? rho / Math.max(median, 1e-4) : 1;
    const p = i * 3;
    const src = bestK * 0 + bestK;
    albedoRgb[p] = Math.min(1.5, rgbs[src].data[p] * scale);
    albedoRgb[p + 1] = Math.min(1.5, rgbs[src].data[p + 1] * scale);
    albedoRgb[p + 2] = Math.min(1.5, rgbs[src].data[p + 2] * scale);
  }

  return {
    nx, ny, nz, albedo, albedoRgb, confidence,
    specularFraction: observations ? specularHits / observations : 0,
    shadowFraction: observations ? shadowHits / observations : 0,
  };
}

function solveWeighted(use: { I: number; l: LightEstimate }[]): [number, number, number] {
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  let bx = 0, by = 0, bz = 0;
  for (const o of use) {
    const w = Math.max(0.15, o.l.intensity);
    const x = o.l.direction[0];
    const y = o.l.direction[1];
    const z = o.l.direction[2];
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
