import { gaussianBlur } from "./image";
import type { Defect, DefectKind, ScaleCalibration, Tolerances } from "./types";

export interface DetectInput {
  width: number;
  height: number;
  residual: Float32Array;
  curvature: Float32Array;
  albedo: Float32Array;
  confidence: Float32Array;
  tolerances: Tolerances;
  scale: ScaleCalibration | null;
  ignore?: Uint8Array | null;
}

interface Component {
  pixels: number[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function detectDefects(input: DetectInput): Defect[] {
  const { width, height, residual, curvature, albedo, confidence } = input;
  const n = width * height;
  const depth = new Float32Array(n);
  const absCurv = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    depth[i] = Math.max(0, -residual[i]);
    absCurv[i] = Math.abs(curvature[i]);
  }
  const noise = residualMad(residual);
  // Real sensor noise lifts the residual floor. A defect still has to clear
  // both the old relative-depth gate and several robust deviations of that noise.
  const depthFloor = Math.max(0.32, noise * 5.5);
  const depthHi = robustThreshold(depth, 0.93, Math.max(0.28, noise * 4.2));
  const depthLo = depthHi * 0.45;
  const curvHi = robustThreshold(absCurv, 0.94, 0.02);

  const seed = new Uint8Array(n);
  const grow = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (confidence[i] < 0.35) continue;
    if (input.ignore?.[i]) continue;
    const strong = depth[i] >= depthHi || (absCurv[i] >= curvHi && depth[i] >= depthLo * 0.6);
    const weak = depth[i] >= depthLo || absCurv[i] >= curvHi * 0.55;
    if (strong) seed[i] = 1;
    if (weak) grow[i] = 1;
  }
  const mask = hysteresis(seed, grow, width, height);
  closeMask(mask, width, height);
  const components = connected(mask, width, height).filter((c) => c.pixels.length >= 8);

  const albedoBlur = gaussianBlur(albedo, width, height, 4);
  const defects: Defect[] = [];
  let id = 1;
  for (const c of components) {
    const stats = measure(c, depth, residual, width);
    if (stats.area < 8 || stats.depth < depthFloor) continue;
    const kind = classify(stats);
    const defect = gradeDefect(
      {
        id: `D${id++}`,
        kind,
        cx: stats.cx,
        cy: stats.cy,
        areaPx: stats.area,
        lengthPx: stats.length,
        widthPx: stats.width,
        depthRel: stats.depth,
        lengthMm: null,
        widthMm: null,
        depthMm: null,
        angleDeg: stats.angle,
        minX: c.minX,
        minY: c.minY,
        maxX: c.maxX,
        maxY: c.maxY,
        grade: "review",
        reasons: [],
      },
      input.tolerances,
      input.scale,
    );
    defects.push(defect);
  }

  // Texture marks: albedo drops that are not already geometric defects.
  const texture = textureMarks(albedo, albedoBlur, mask, width, height);
  for (const t of texture) {
    defects.push({
      id: `T${id++}`,
      kind: "texture",
      cx: t.cx,
      cy: t.cy,
      areaPx: t.area,
      lengthPx: t.length,
      widthPx: t.width,
      depthRel: 0,
      lengthMm: input.scale ? t.length * input.scale.mmPerPixel : null,
      widthMm: input.scale ? t.width * input.scale.mmPerPixel : null,
      depthMm: null,
      angleDeg: t.angle,
      minX: t.cx - t.length / 2,
      minY: t.cy - t.width / 2,
      maxX: t.cx + t.length / 2,
      maxY: t.cy + t.width / 2,
      grade: "review",
      reasons: ["Albedo change without matching relief. Not graded as a shape defect."],
    });
  }

  defects.sort((a, b) => b.depthRel * b.areaPx - a.depthRel * a.areaPx);
  return defects;
}

function residualMad(residual: Float32Array): number {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(residual.length / 5000));
  for (let i = 0; i < residual.length; i += step) sample.push(residual[i]);
  sample.sort((a, b) => a - b);
  const median = sample[Math.floor(sample.length / 2)] ?? 0;
  const dev = sample.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  return dev[Math.floor(dev.length / 2)] ?? 0;
}

function robustThreshold(data: Float32Array, pct: number, floor: number): number {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(data.length / 4000));
  for (let i = 0; i < data.length; i += step) sample.push(data[i]);
  sample.sort((a, b) => a - b);
  const v = sample[Math.min(sample.length - 1, Math.floor(pct * (sample.length - 1)))] ?? 0;
  return Math.max(floor, v);
}

function hysteresis(seed: Uint8Array, grow: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(seed.length);
  const stack: number[] = [];
  for (let i = 0; i < seed.length; i++) {
    if (seed[i]) {
      out[i] = 1;
      stack.push(i);
    }
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % width;
    const y = (i / width) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const j = yy * width + xx;
        if (!out[j] && grow[j]) {
          out[j] = 1;
          stack.push(j);
        }
      }
    }
  }
  return out;
}

function closeMask(mask: Uint8Array, width: number, height: number): void {
  const dil = mask.slice();
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (mask[i]) continue;
      if (mask[i - 1] || mask[i + 1] || mask[i - width] || mask[i + width]) dil[i] = 1;
    }
  }
  mask.set(dil);
}

function connected(mask: Uint8Array, width: number, height: number): Component[] {
  const seen = new Uint8Array(mask.length);
  const out: Component[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue;
    const pixels: number[] = [];
    const stack = [i];
    seen[i] = 1;
    let minX = width, minY = height, maxX = 0, maxY = 0;
    while (stack.length) {
      const p = stack.pop()!;
      pixels.push(p);
      const x = p % width;
      const y = (p / width) | 0;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const j = yy * width + xx;
        if (mask[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    out.push({ pixels, minX, minY, maxX, maxY });
  }
  return out;
}

function measure(c: Component, depth: Float32Array, residual: Float32Array, width: number) {
  let sx = 0, sy = 0, maxD = 0;
  for (const p of c.pixels) {
    sx += p % width;
    sy += (p / width) | 0;
    maxD = Math.max(maxD, depth[p], Math.max(0, -residual[p]));
  }
  const cx = sx / c.pixels.length;
  const cy = sy / c.pixels.length;
  let xx = 0, xy = 0, yy = 0;
  for (const p of c.pixels) {
    const dx = (p % width) - cx;
    const dy = ((p / width) | 0) - cy;
    xx += dx * dx; xy += dx * dy; yy += dy * dy;
  }
  const n = c.pixels.length;
  xx /= n; xy /= n; yy /= n;
  const trace = xx + yy;
  const det = xx * yy - xy * xy;
  const disc = Math.sqrt(Math.max(0, trace * trace - 4 * det));
  const l1 = (trace + disc) / 2;
  const l2 = (trace - disc) / 2;
  const major = Math.sqrt(Math.max(l1, 1e-6)) * 4;
  const minor = Math.sqrt(Math.max(l2, 1e-6)) * 4;
  const angle = (Math.atan2(2 * xy, xx - yy) * 90) / Math.PI;
  const halfWidth = halfDepthWidth(c, depth, width, cx, cy, angle);
  return {
    cx, cy,
    area: n,
    length: Math.max(major, c.maxX - c.minX, c.maxY - c.minY),
    width: halfWidth || Math.max(1, minor),
    depth: maxD,
    angle,
    elongation: major / Math.max(minor, 1),
  };
}

function halfDepthWidth(
  c: Component,
  depth: Float32Array,
  width: number,
  cx: number,
  cy: number,
  angleDeg: number,
): number {
  const set = new Set(c.pixels);
  let maxD = 0;
  for (const p of c.pixels) maxD = Math.max(maxD, depth[p]);
  if (maxD <= 0) return 0;
  const half = maxD * 0.5;
  const ang = ((angleDeg + 90) * Math.PI) / 180;
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  let span = 0;
  for (const dir of [-1, 1]) {
    for (let t = 0; t < 40; t++) {
      const x = Math.round(cx + dir * dx * t);
      const y = Math.round(cy + dir * dy * t);
      const i = y * width + x;
      if (!set.has(i) || depth[i] < half) break;
      span++;
    }
  }
  return Math.max(1, span);
}

function classify(stats: { elongation: number; length: number; width: number; area: number; depth: number }): DefectKind {
  if (stats.elongation >= 2.4 && stats.length >= 14) return "scratch";
  // Width is measured at half depth, so a small bowl stays a pit even if the
  // shallow tail of the depression makes the raw blob larger.
  if (stats.width <= 12 && stats.elongation < 2.4) return "pit";
  return "dent";
}

function gradeDefect(defect: Defect, tol: Tolerances, scale: ScaleCalibration | null): Defect {
  const reasons: string[] = [];
  if (scale) {
    defect.lengthMm = defect.lengthPx * scale.mmPerPixel;
    defect.widthMm = defect.widthPx * scale.mmPerPixel;
    defect.depthMm = defect.depthRel * scale.mmPerPixel;
  }
  if (defect.kind === "scratch") {
    const length = defect.lengthMm ?? defect.lengthPx;
    const limit = defect.lengthMm == null ? tol.maxScratchLengthPx : tol.maxScratchLengthMm;
    if (length > limit) reasons.push(`Length ${fmt(length, defect.lengthMm != null)} exceeds ${fmt(limit, defect.lengthMm != null)}.`);
    if (defect.widthMm != null && defect.widthMm > tol.maxScratchWidthMm) {
      reasons.push(`Width ${defect.widthMm.toFixed(2)} mm exceeds ${tol.maxScratchWidthMm.toFixed(2)} mm.`);
    }
  } else if (defect.kind === "pit") {
    const dia = defect.lengthMm ?? defect.lengthPx;
    const limit = defect.lengthMm == null ? tol.maxPitDiameterPx : tol.maxPitDiameterMm;
    if (dia > limit) reasons.push(`Pit size ${fmt(dia, defect.lengthMm != null)} exceeds ${fmt(limit, defect.lengthMm != null)}.`);
  } else if (defect.kind === "dent") {
    const depth = defect.depthMm ?? defect.depthRel;
    const limit = defect.depthMm == null ? tol.maxDentDepthRel : tol.maxDentDepthMm;
    if (depth > limit) reasons.push(`Dent depth ${fmt(depth, defect.depthMm != null)} exceeds ${fmt(limit, defect.depthMm != null)}.`);
    if (defect.lengthMm != null && defect.lengthMm > tol.maxDentDiameterMm) {
      reasons.push(`Dent span ${defect.lengthMm.toFixed(2)} mm exceeds ${tol.maxDentDiameterMm.toFixed(2)} mm.`);
    }
  }
  defect.reasons = reasons;
  defect.grade = reasons.length ? "fail" : "pass";
  return defect;
}

function fmt(v: number, mm: boolean): string {
  return mm ? `${v.toFixed(2)} mm` : `${v.toFixed(1)} px`;
}

function textureMarks(
  albedo: Float32Array,
  blur: Float32Array,
  geomMask: Uint8Array,
  width: number,
  height: number,
): { cx: number; cy: number; area: number; length: number; width: number; angle: number }[] {
  const mask = new Uint8Array(albedo.length);
  for (let i = 0; i < albedo.length; i++) {
    if (geomMask[i]) continue;
    if (blur[i] - albedo[i] > 0.12 && albedo[i] < 0.5) mask[i] = 1;
  }
  return connected(mask, width, height)
    .filter((c) => c.pixels.length >= 20)
    .map((c) => {
      let sx = 0, sy = 0;
      for (const p of c.pixels) {
        sx += p % width;
        sy += (p / width) | 0;
      }
      return {
        cx: sx / c.pixels.length,
        cy: sy / c.pixels.length,
        area: c.pixels.length,
        length: Math.max(c.maxX - c.minX, c.maxY - c.minY),
        width: Math.min(c.maxX - c.minX, c.maxY - c.minY),
        angle: 0,
      };
    });
}

export function overallGrade(defects: Defect[], tolerances: Tolerances): "pass" | "fail" | "review" {
  const shape = defects.filter((d) => d.kind !== "texture");
  if (shape.some((d) => d.grade === "fail")) return "fail";
  if (shape.length > tolerances.maxDefectCount) return "fail";
  if (shape.some((d) => d.grade === "review")) return "review";
  return "pass";
}
