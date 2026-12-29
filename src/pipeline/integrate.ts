import { fft2d, nextPow2 } from "./fft";
import { gaussianBlur } from "./image";

export function integrateNormals(
  nx: Float32Array,
  ny: Float32Array,
  nz: Float32Array,
  width: number,
  height: number,
  flip: boolean,
): Float32Array {
  const sign = flip ? -1 : 1;
  const p = new Float32Array(width * height);
  const q = new Float32Array(width * height);
  for (let i = 0; i < p.length; i++) {
    const z = Math.max(0.08, nz[i]);
    p[i] = sign * (-nx[i] / z);
    q[i] = sign * (-ny[i] / z);
  }
  return frankotChellappa(p, q, width, height);
}

function frankotChellappa(p: Float32Array, q: Float32Array, width: number, height: number): Float32Array {
  const W = nextPow2(width);
  const H = nextPow2(height);
  const pRe = new Float64Array(W * H);
  const pIm = new Float64Array(W * H);
  const qRe = new Float64Array(W * H);
  const qIm = new Float64Array(W * H);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pRe[y * W + x] = p[y * width + x];
      qRe[y * W + x] = q[y * width + x];
    }
  }
  fft2d(pRe, pIm, W, H, false);
  fft2d(qRe, qIm, W, H, false);
  const zRe = new Float64Array(W * H);
  const zIm = new Float64Array(W * H);
  for (let y = 0; y < H; y++) {
    const wy = y <= H / 2 ? y : y - H;
    const fy = (2 * Math.PI * wy) / H;
    for (let x = 0; x < W; x++) {
      const wx = x <= W / 2 ? x : x - W;
      const fx = (2 * Math.PI * wx) / W;
      const denom = fx * fx + fy * fy;
      const i = y * W + x;
      if (denom < 1e-12) {
        zRe[i] = 0;
        zIm[i] = 0;
        continue;
      }
      // Z = (-j fx P - j fy Q) / (fx^2 + fy^2)
      // -j * (a+jb) = b - j a
      const pR = pRe[i], pI = pIm[i];
      const qR = qRe[i], qI = qIm[i];
      const re = (fx * pI + fy * qI) / denom;
      const im = (-fx * pR - fy * qR) / denom;
      zRe[i] = re;
      zIm[i] = im;
    }
  }
  fft2d(zRe, zIm, W, H, true);
  const out = new Float32Array(width * height);
  let mean = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = zRe[y * W + x];
      out[y * width + x] = v;
      mean += v;
    }
  }
  mean /= out.length;
  for (let i = 0; i < out.length; i++) out[i] -= mean;
  return out;
}

export function detrend(heightMap: Float32Array, width: number, height: number): Float32Array {
  // Remove a best-fit plane so a tilted part does not dominate the residual.
  let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, s1 = 0;
  let sxz = 0, syz = 0, sz = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const z = heightMap[y * width + x];
      sxx += x * x; sxy += x * y; sx += x;
      syy += y * y; sy += y; s1 += 1;
      sxz += x * z; syz += y * z; sz += z;
    }
  }
  const m = [
    sxx, sxy, sx,
    sxy, syy, sy,
    sx, sy, s1,
  ];
  const b = [sxz, syz, sz];
  const coef = solvePlane(m, b);
  const out = new Float32Array(heightMap.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      out[i] = heightMap[i] - (coef[0] * x + coef[1] * y + coef[2]);
    }
  }
  return out;
}

function solvePlane(m: number[], b: number[]): [number, number, number] {
  const a = m.slice();
  const x = b.slice();
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(a[r * 3 + col]) > Math.abs(a[piv * 3 + col])) piv = r;
    for (let c = 0; c < 3; c++) {
      const t = a[col * 3 + c];
      a[col * 3 + c] = a[piv * 3 + c];
      a[piv * 3 + c] = t;
    }
    const tb = x[col]; x[col] = x[piv]; x[piv] = tb;
    const diag = a[col * 3 + col] || 1e-12;
    for (let r = col + 1; r < 3; r++) {
      const f = a[r * 3 + col] / diag;
      for (let c = col; c < 3; c++) a[r * 3 + c] -= f * a[col * 3 + c];
      x[r] -= f * x[col];
    }
  }
  const out: [number, number, number] = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let s = x[r];
    for (let c = r + 1; c < 3; c++) s -= a[r * 3 + c] * out[c];
    out[r] = s / (a[r * 3 + r] || 1e-12);
  }
  return out;
}

export function meanCurvature(
  nx: Float32Array,
  ny: Float32Array,
  width: number,
  height: number,
): Float32Array {
  const out = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const dnx = (nx[i + 1] - nx[i - 1]) * 0.5;
      const dny = (ny[i + width] - ny[i - width]) * 0.5;
      out[i] = dnx + dny;
    }
  }
  return out;
}

export function localResidual(heightMap: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const form = gaussianBlur(heightMap, width, height, sigma);
  const out = new Float32Array(heightMap.length);
  for (let i = 0; i < out.length; i++) out[i] = heightMap[i] - form[i];
  return out;
}

export function roughness(residual: Float32Array, mmPerPixel: number | null): { sa: number; sq: number; unit: "relative" | "mm" } {
  let sa = 0;
  let sq = 0;
  for (let i = 0; i < residual.length; i++) {
    sa += Math.abs(residual[i]);
    sq += residual[i] * residual[i];
  }
  sa /= residual.length;
  sq = Math.sqrt(sq / residual.length);
  if (mmPerPixel) return { sa: sa * mmPerPixel, sq: sq * mmPerPixel, unit: "mm" };
  return { sa, sq, unit: "relative" };
}
