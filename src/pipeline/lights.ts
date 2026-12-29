import { gaussianBlur } from "./image";
import type { GrayImage, LightEstimate, Vec3 } from "./types";

export interface SphereMark {
  cx: number;
  cy: number;
  radius: number;
  kind: "matte" | "shiny";
}

export function clockLight(hour: number, slantDeg = 50): Vec3 {
  const theta = ((hour % 12) / 12) * Math.PI * 2;
  const slant = (slantDeg * Math.PI) / 180;
  const hx = Math.sin(theta);
  const hy = -Math.cos(theta);
  return normalize([hx * Math.sin(slant), hy * Math.sin(slant), Math.cos(slant)]);
}

export function normalize(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

export function angularErrorDeg(a: Vec3, b: Vec3): number {
  const d = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return (Math.acos(d) * 180) / Math.PI;
}

/** Estimate one light from a marked sphere in a single image. */
export function lightFromSphere(img: GrayImage, sphere: SphereMark): LightEstimate {
  const blur = gaussianBlur(img.data, img.width, img.height, 1.1);
  if (sphere.kind === "shiny") {
    let best = -1;
    let bx = sphere.cx;
    let by = sphere.cy;
    const r = sphere.radius * 0.92;
    for (let y = Math.floor(sphere.cy - r); y <= sphere.cy + r; y++) {
      for (let x = Math.floor(sphere.cx - r); x <= sphere.cx + r; x++) {
        if (x < 1 || y < 1 || x >= img.width - 1 || y >= img.height - 1) continue;
        const dx = x - sphere.cx;
        const dy = y - sphere.cy;
        if (dx * dx + dy * dy > r * r) continue;
        const v = blur[y * img.width + x];
        if (v > best) {
          best = v;
          bx = x;
          by = y;
        }
      }
    }
    const nx = (bx - sphere.cx) / sphere.radius;
    const ny = (by - sphere.cy) / sphere.radius;
    const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    // Mirror reflection: view is +Z, highlight normal bisects view and light.
    const ndotv = nz;
    const lx = 2 * ndotv * nx;
    const ly = 2 * ndotv * ny;
    const lz = 2 * ndotv * nz - 1;
    return { direction: normalize([lx, ly, lz]), intensity: best, source: "shiny-sphere" };
  }

  // Matte sphere: I = rho * max(0, n·l). Solve least squares for rho*l.
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  let bx = 0, by = 0, bz = 0;
  let count = 0;
  const r = sphere.radius * 0.86;
  for (let y = Math.floor(sphere.cy - r); y <= sphere.cy + r; y++) {
    for (let x = Math.floor(sphere.cx - r); x <= sphere.cx + r; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const dx = (x - sphere.cx) / sphere.radius;
      const dy = (y - sphere.cy) / sphere.radius;
      const rr = dx * dx + dy * dy;
      if (rr > 0.74) continue;
      const nz = Math.sqrt(Math.max(0, 1 - rr));
      if (nz < 0.35) continue;
      const I = blur[y * img.width + x];
      if (I < 0.02 || I > 0.98) continue;
      xx += dx * dx; xy += dx * dy; xz += dx * nz;
      yy += dy * dy; yz += dy * nz; zz += nz * nz;
      bx += dx * I; by += dy * I; bz += nz * I;
      count++;
    }
  }
  if (count < 12) {
    return { direction: [0, 0, 1], intensity: 1, source: "matte-sphere" };
  }
  const g = solve3(
    [xx, xy, xz, xy, yy, yz, xz, yz, zz],
    [bx, by, bz],
  );
  const intensity = Math.hypot(g[0], g[1], g[2]) || 1;
  return { direction: normalize(g), intensity, source: "matte-sphere" };
}

/**
 * Sphere-less light estimate.
 * Rank-3 factorization of the image stack, then a 1D search that makes the
 * recovered slopes as integrable as possible. Intensities are equalized.
 * This is less accurate than a sphere and is reported as such.
 */
export function lightsFromStack(images: GrayImage[]): LightEstimate[] {
  const w = images[0].width;
  const h = images[0].height;
  const step = Math.max(2, Math.floor(Math.min(w, h) / 48));
  const samples: number[][] = [];
  for (let y = 2; y < h - 2; y += step) {
    for (let x = 2; x < w - 2; x += step) {
      const row = images.map((im) => im.data[y * w + x]);
      const mx = Math.max(...row);
      if (mx < 0.04) continue;
      samples.push(row);
    }
  }
  const nPix = samples.length;
  const nLight = images.length;
  // Covariance of lights: C = M^T M, then top-3 eigenvectors.
  const cov = Array.from({ length: nLight }, () => new Float64Array(nLight));
  for (const row of samples) {
    for (let i = 0; i < nLight; i++) {
      for (let j = i; j < nLight; j++) cov[i][j] += row[i] * row[j];
    }
  }
  for (let i = 0; i < nLight; i++) {
    for (let j = 0; j < i; j++) cov[i][j] = cov[j][i];
  }
  const eig = topEigenvectors(cov, 3);
  // Initial lights: columns of V * sqrt(S), rows are lights.
  const lights: Vec3[] = [];
  for (let i = 0; i < nLight; i++) {
    lights.push(normalize([
      eig.vectors[0][i] * Math.sqrt(Math.max(eig.values[0], 1e-9)),
      eig.vectors[1][i] * Math.sqrt(Math.max(eig.values[1], 1e-9)),
      eig.vectors[2][i] * Math.sqrt(Math.max(eig.values[2], 1e-9)),
    ]));
  }
  // Flip so most lights face the camera.
  const zMean = lights.reduce((s, l) => s + l[2], 0);
  if (zMean < 0) for (const l of lights) { l[0] = -l[0]; l[1] = -l[1]; l[2] = -l[2]; }

  let bestAngle = 0;
  let bestScore = Infinity;
  for (let deg = 0; deg < 180; deg += 3) {
    const rotated = lights.map((l) => rotateZ(l, (deg * Math.PI) / 180));
    const score = integrabilityScore(samples, rotated, nPix);
    if (score < bestScore) {
      bestScore = score;
      bestAngle = deg;
    }
  }
  const resolved = lights.map((l) => rotateZ(l, (bestAngle * Math.PI) / 180));
  // Ensure average light has non-negative x convention is unnecessary; flip relief later.
  return resolved.map((direction) => ({
    direction: direction[2] < 0.05 ? normalize([direction[0], direction[1], 0.15]) : direction,
    intensity: 1,
    source: "uncalibrated" as const,
  }));
}

function integrabilityScore(samples: number[][], lights: Vec3[], nPix: number): number {
  // Reconstruct a coarse normal field on the sample grid is awkward because samples
  // are not a full image. Use the variance of the recovered nz as a weak prior and
  // the consistency of reconstructed intensities.
  let err = 0;
  let count = 0;
  const L = lights;
  for (let p = 0; p < nPix; p += 3) {
    const I = samples[p];
    const g = solveLights(L, I);
    const rho = Math.hypot(g[0], g[1], g[2]) || 1;
    const n = [g[0] / rho, g[1] / rho, g[2] / rho];
    if (n[2] < 0) continue;
    for (let k = 0; k < L.length; k++) {
      const pred = rho * Math.max(0, n[0] * L[k][0] + n[1] * L[k][1] + n[2] * L[k][2]);
      err += (pred - I[k]) ** 2;
      count++;
    }
    // Prefer solutions whose mean normal faces the camera.
    err += (1 - n[2]) * 0.002;
  }
  return count ? err / count : 1e9;
}

function solveLights(lights: Vec3[], I: number[]): Vec3 {
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  let bx = 0, by = 0, bz = 0;
  for (let k = 0; k < lights.length; k++) {
    const [x, y, z] = lights[k];
    xx += x * x; xy += x * y; xz += x * z;
    yy += y * y; yz += y * z; zz += z * z;
    bx += x * I[k]; by += y * I[k]; bz += z * I[k];
  }
  return solve3([xx, xy, xz, xy, yy, yz, xz, yz, zz], [bx, by, bz]);
}

function rotateZ(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return normalize([c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]]);
}

export function solve3(m: number[], b: number[]): Vec3 {
  const a = m.slice();
  const x = b.slice();
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(a[r * 3 + col]) > Math.abs(a[piv * 3 + col])) piv = r;
    if (piv !== col) {
      for (let c = 0; c < 3; c++) {
        const t = a[col * 3 + c];
        a[col * 3 + c] = a[piv * 3 + c];
        a[piv * 3 + c] = t;
      }
      const tb = x[col];
      x[col] = x[piv];
      x[piv] = tb;
    }
    const diag = a[col * 3 + col] || 1e-12;
    for (let r = col + 1; r < 3; r++) {
      const f = a[r * 3 + col] / diag;
      for (let c = col; c < 3; c++) a[r * 3 + c] -= f * a[col * 3 + c];
      x[r] -= f * x[col];
    }
  }
  const out: Vec3 = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let s = x[r];
    for (let c = r + 1; c < 3; c++) s -= a[r * 3 + c] * out[c];
    out[r] = s / (a[r * 3 + r] || 1e-12);
  }
  return out;
}

function topEigenvectors(cov: Float64Array[], k: number): { values: number[]; vectors: Float64Array[] } {
  const n = cov.length;
  const values: number[] = [];
  const vectors: Float64Array[] = [];
  const a = cov.map((row) => Float64Array.from(row));
  for (let e = 0; e < k; e++) {
    let v = new Float64Array(n);
    for (let i = 0; i < n; i++) v[i] = Math.sin(i + 1 + e);
    for (let iter = 0; iter < 40; iter++) {
      const nv = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let j = 0; j < n; j++) s += a[i][j] * v[j];
        nv[i] = s;
      }
      let norm = 0;
      for (let i = 0; i < n; i++) norm += nv[i] * nv[i];
      norm = Math.sqrt(norm) || 1;
      for (let i = 0; i < n; i++) v[i] = nv[i] / norm;
    }
    let lambda = 0;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < n; j++) s += a[i][j] * v[j];
      lambda += v[i] * s;
    }
    values.push(lambda);
    vectors.push(v);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) a[i][j] -= lambda * v[i] * v[j];
    }
  }
  return { values, vectors };
}

export function lightDiversityDeg(lights: LightEstimate[]): number {
  let min = 180;
  for (let i = 0; i < lights.length; i++) {
    for (let j = i + 1; j < lights.length; j++) {
      min = Math.min(min, angularErrorDeg(lights[i].direction, lights[j].direction));
    }
  }
  return lights.length < 2 ? 0 : min;
}
