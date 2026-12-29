import { laplacianVariance } from "./image";
import type { GrayImage } from "./types";

export interface LiveQuality {
  brightness: number;
  sharpness: number;
  clipped: number;
  drift: number | null;
  ready: boolean;
  notes: string[];
}

/** Score one preview or captured frame before it joins the set. */
export function scoreFrame(frame: GrayImage, reference: GrayImage | null): LiveQuality {
  const brightness = percentile(frame.data, 0.98);
  const sharpness = laplacianVariance(frame);
  let clipped = 0;
  for (let i = 0; i < frame.data.length; i++) if (frame.data[i] > 0.98) clipped++;
  clipped /= frame.data.length;
  const drift = reference ? meanAbsDiff(frame, reference) : null;
  const notes: string[] = [];
  if (brightness < 0.08) notes.push("The frame is dark. Raise the lamp or the exposure.");
  if (sharpness < 0.00002 && brightness > 0.08) notes.push("The frame looks soft. Hold the camera still.");
  if (clipped > 0.04) notes.push("Highlights are clipped. Lower the exposure or move the lamp back.");
  if (drift != null && drift > 0.045) notes.push("The part or the camera moved since the first frame.");
  return {
    brightness,
    sharpness,
    clipped,
    drift,
    ready: notes.length === 0,
    notes,
  };
}

export function grayFromRgba(data: Uint8ClampedArray, width: number, height: number, step = 4): GrayImage {
  const outW = Math.max(8, Math.floor(width / step));
  const outH = Math.max(8, Math.floor(height / step));
  const gray = new Float32Array(outW * outH);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(width - 1, x * step);
      const sy = Math.min(height - 1, y * step);
      const p = (sy * width + sx) * 4;
      const r = data[p] / 255;
      const g = data[p + 1] / 255;
      const b = data[p + 2] / 255;
      gray[y * outW + x] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
  }
  return { width: outW, height: outH, data: gray };
}

function percentile(data: Float32Array, q: number): number {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(data.length / 2500));
  for (let i = 0; i < data.length; i += step) sample.push(data[i]);
  sample.sort((a, b) => a - b);
  return sample[Math.min(sample.length - 1, Math.floor(sample.length * q))] ?? 0;
}

function meanAbsDiff(a: GrayImage, b: GrayImage): number {
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  let sum = 0;
  let n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ax = Math.min(a.width - 1, Math.round((x * (a.width - 1)) / Math.max(1, w - 1)));
      const ay = Math.min(a.height - 1, Math.round((y * (a.height - 1)) / Math.max(1, h - 1)));
      const bx = Math.min(b.width - 1, Math.round((x * (b.width - 1)) / Math.max(1, w - 1)));
      const by = Math.min(b.height - 1, Math.round((y * (b.height - 1)) / Math.max(1, h - 1)));
      sum += Math.abs(a.data[ay * a.width + ax] - b.data[by * b.width + bx]);
      n++;
    }
  }
  return n ? sum / n : 0;
}
