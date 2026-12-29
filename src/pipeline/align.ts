import { fft2d, nextPow2 } from "./fft";
import type { GrayImage } from "./types";
import { shiftGray, warpGray } from "./image";

export interface Shift {
  dx: number;
  dy: number;
  score: number;
}

export interface Rigid {
  dx: number;
  dy: number;
  /** Correction angle in degrees. See warpRgb. */
  angleDeg: number;
  score: number;
}

/** Phase correlation. Returns the shift that moves `moving` onto `reference`. */
export function estimateShift(reference: GrayImage, moving: GrayImage): Shift {
  const width = nextPow2(Math.max(reference.width, moving.width));
  const height = nextPow2(Math.max(reference.height, moving.height));
  const aRe = new Float64Array(width * height);
  const aIm = new Float64Array(width * height);
  const bRe = new Float64Array(width * height);
  const bIm = new Float64Array(width * height);
  paste(gradient(reference), aRe, width, height);
  paste(gradient(moving), bRe, width, height);
  fft2d(aRe, aIm, width, height, false);
  fft2d(bRe, bIm, width, height, false);
  const cRe = new Float64Array(width * height);
  const cIm = new Float64Array(width * height);
  for (let i = 0; i < cRe.length; i++) {
    const re = aRe[i] * bRe[i] + aIm[i] * bIm[i];
    const im = aIm[i] * bRe[i] - aRe[i] * bIm[i];
    const mag = Math.hypot(re, im) || 1;
    cRe[i] = re / mag;
    cIm[i] = im / mag;
  }
  fft2d(cRe, cIm, width, height, true);
  let best = -Infinity;
  let bx = 0;
  let by = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = cRe[y * width + x];
      if (v > best) {
        best = v;
        bx = x;
        by = y;
      }
    }
  }
  const dx = bx > width / 2 ? bx - width : bx;
  const dy = by > height / 2 ? by - height : by;
  const sub = parabolic(cRe, width, height, bx, by);
  return { dx: dx + sub.dx, dy: dy + sub.dy, score: best };
}

function gradient(img: GrayImage): GrayImage {
  const data = new Float32Array(img.data.length);
  for (let y = 1; y < img.height - 1; y++) {
    for (let x = 1; x < img.width - 1; x++) {
      const i = y * img.width + x;
      const gx = img.data[i + 1] - img.data[i - 1];
      const gy = img.data[i + img.width] - img.data[i - img.width];
      data[i] = Math.hypot(gx, gy);
    }
  }
  return { width: img.width, height: img.height, data };
}

function paste(img: GrayImage, dest: Float64Array, width: number, height: number): void {
  const mean = average(img.data);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      dest[y * width + x] = img.data[y * img.width + x] - mean;
    }
  }
  void height;
}

function average(data: Float32Array): number {
  let s = 0;
  for (let i = 0; i < data.length; i++) s += data[i];
  return s / data.length;
}

function parabolic(
  data: Float64Array,
  width: number,
  height: number,
  x: number,
  y: number,
): { dx: number; dy: number } {
  const at = (xx: number, yy: number) => data[((yy + height) % height) * width + ((xx + width) % width)];
  const dx = peakOffset(at(x - 1, y), at(x, y), at(x + 1, y));
  const dy = peakOffset(at(x, y - 1), at(x, y), at(x, y + 1));
  return { dx, dy };
}

function peakOffset(l: number, c: number, r: number): number {
  const denom = l - 2 * c + r;
  if (Math.abs(denom) < 1e-12) return 0;
  return Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / denom));
}

export function alignToReference(reference: GrayImage, moving: GrayImage): { image: GrayImage; shift: Shift } {
  const shift = estimateShift(reference, moving);
  return { image: shiftGray(moving, shift.dx, shift.dy), shift };
}

/**
 * Rotation-aware alignment. A small angle search is enough for a braced camera:
 * phone drift is usually a few degrees, not a free similarity transform.
 * Scale is left unchanged because photometric stereo assumes a fixed viewpoint.
 */
export function estimateRigid(reference: GrayImage, moving: GrayImage): Rigid {
  const coarse = searchAngle(reference, moving, -8, 8, 1);
  const fine = searchAngle(reference, moving, coarse.angleDeg - 1, coarse.angleDeg + 1, 0.25);
  const translationOnly = estimateShift(reference, moving);
  if (translationOnly.score > fine.score + 0.002 && Math.abs(fine.angleDeg) < 0.4) {
    return { dx: translationOnly.dx, dy: translationOnly.dy, angleDeg: 0, score: translationOnly.score };
  }
  return fine;
}

export function alignRigid(reference: GrayImage, moving: GrayImage): { image: GrayImage; rigid: Rigid } {
  const rigid = estimateRigid(reference, moving);
  return { image: warpGray(moving, rigid.dx, rigid.dy, rigid.angleDeg), rigid };
}

function searchAngle(reference: GrayImage, moving: GrayImage, from: number, to: number, step: number): Rigid {
  let best: Rigid = { dx: 0, dy: 0, angleDeg: 0, score: -Infinity };
  for (let angle = from; angle <= to + 1e-6; angle += step) {
    const rotated = warpGray(moving, 0, 0, angle);
    const shift = estimateShift(reference, rotated);
    if (shift.score > best.score) {
      best = { dx: shift.dx, dy: shift.dy, angleDeg: angle, score: shift.score };
    }
  }
  return best;
}
