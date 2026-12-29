import { linearToSrgb } from "../pipeline/image";
import type { Defect, InspectionMaps } from "../pipeline/types";

export type MapMode = "photo" | "albedo" | "normals" | "height" | "curvature" | "residual" | "defects" | "relight" | "holdout" | "confidence";

export function paintMap(
  canvas: HTMLCanvasElement,
  maps: InspectionMaps,
  mode: MapMode,
  defects: Defect[],
  light: [number, number, number],
  selectedId: string | null,
  holdout?: Float32Array,
): void {
  const { width, height } = maps;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.createImageData(width, height);
  const hRange = percentileRange(maps.heightMap);
  const cRange = percentileRange(maps.curvature);
  const rRange = percentileRange(maps.residual);
  for (let i = 0; i < width * height; i++) {
    let r = 0, g = 0, b = 0;
    if (mode === "photo") {
      const v = linearToSrgb(maps.preview[i]);
      r = g = b = v;
    } else if (mode === "albedo") {
      const v = linearToSrgb(Math.min(1, maps.albedo[i]));
      r = g = b = v;
    } else if (mode === "normals") {
      r = Math.round((maps.nx[i] * 0.5 + 0.5) * 255);
      g = Math.round((maps.ny[i] * 0.5 + 0.5) * 255);
      b = Math.round((maps.nz[i] * 0.5 + 0.5) * 255);
    } else if (mode === "height") {
      const t = clamp01((maps.heightMap[i] - hRange.min) / (hRange.max - hRange.min || 1));
      r = Math.round(40 + t * 190);
      g = Math.round(36 + t * 180);
      b = Math.round(30 + t * 150);
    } else if (mode === "curvature") {
      const t = clamp01((maps.curvature[i] - cRange.min) / (cRange.max - cRange.min || 1));
      r = Math.round(30 + t * 200);
      g = Math.round(40 + (1 - Math.abs(t - 0.5) * 2) * 140);
      b = Math.round(50 + (1 - t) * 160);
    } else if (mode === "residual") {
      const t = clamp01((maps.residual[i] - rRange.min) / (rRange.max - rRange.min || 1));
      const v = Math.round(24 + t * 220);
      r = v; g = v - 2; b = v - 8;
    } else if (mode === "defects") {
      const v = linearToSrgb(maps.preview[i]);
      r = Math.round(v * 0.72); g = Math.round(v * 0.72); b = Math.round(v * 0.7);
    } else if (mode === "holdout") {
      const t = clamp01((holdout?.[i] ?? 0) / 0.18);
      r = Math.round(40 + t * 190);
      g = Math.round(46 + (1 - t) * 40);
      b = Math.round(48 + (1 - t) * 30);
    } else if (mode === "confidence") {
      const t = clamp01(maps.confidence[i]);
      r = Math.round(48 + (1 - t) * 160);
      g = Math.round(42 + t * 150);
      b = Math.round(40 + t * 70);
    } else {
      const ndotl = Math.max(0, maps.nx[i] * light[0] + maps.ny[i] * light[1] + maps.nz[i] * light[2]);
      const shade = Math.min(1, maps.albedo[i] * (0.08 + 0.92 * ndotl));
      const v = linearToSrgb(shade);
      r = v; g = Math.round(v * 0.98); b = Math.round(v * 0.94);
    }
    const p = i * 4;
    image.data[p] = r;
    image.data[p + 1] = g;
    image.data[p + 2] = b;
    image.data[p + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  if (mode === "defects" || mode === "relight") {
    for (const d of defects) {
      ctx.strokeStyle = d.kind === "texture" ? "#c5c1b7" : d.id === selectedId ? "#e0b15a" : d.grade === "fail" ? "#e08a7c" : "#b7d0b4";
      ctx.lineWidth = d.id === selectedId ? 2 : 1;
      const pad = 3;
      ctx.strokeRect(d.minX - pad, d.minY - pad, d.maxX - d.minX + pad * 2, d.maxY - d.minY + pad * 2);
    }
  }
}

function percentileRange(data: Float32Array): { min: number; max: number } {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(data.length / 5000));
  for (let i = 0; i < data.length; i += step) sample.push(data[i]);
  sample.sort((a, b) => a - b);
  return {
    min: sample[Math.floor(sample.length * 0.02)] ?? 0,
    max: sample[Math.floor(sample.length * 0.98)] ?? 1,
  };
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}
