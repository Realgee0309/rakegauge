import { alignToReference } from "./align";
import { detectDefects, overallGrade } from "./defects";
import { cropRgb, resizeRgb, rgbToGray, shiftRgb } from "./image";
import { detrend, integrateNormals, localResidual, meanCurvature, roughness } from "./integrate";
import { clockLight, lightFromSphere, lightsFromStack, type SphereMark } from "./lights";
import { assessCapture } from "./quality";
import { photometricStereo } from "./stereo";
import type {
  GrayImage,
  InspectionResult,
  LightEstimate,
  RgbImage,
  ScaleCalibration,
  Tolerances,
  Vec3,
} from "./types";
import { DEFAULT_TOLERANCES } from "./types";

export interface InspectOptions {
  lights?: Vec3[];
  clockHours?: number[];
  slantDeg?: number;
  sphere?: SphereMark | null;
  uncalibrated?: boolean;
  flipRelief?: boolean;
  maxSide?: number;
  roi?: { x: number; y: number; w: number; h: number } | null;
  tolerances?: Tolerances;
  scale?: ScaleCalibration | null;
}

export function inspectSet(images: RgbImage[], options: InspectOptions = {}): InspectionResult {
  if (images.length < 3) {
    throw new Error("At least three images from different light directions are required.");
  }
  const maxSide = options.maxSide ?? 320;
  const prepared = images.map((img) => downscale(img, maxSide));
  const roi = options.roi ? scaleRoi(options.roi, images[0], prepared[0]) : null;
  const cropped = roi
    ? prepared.map((img) => cropRgb(img, roi.x, roi.y, roi.w, roi.h))
    : prepared;

  const refGray = rgbToGray(cropped[0]);
  const alignedRgb: RgbImage[] = [cropped[0]];
  const alignedGray: GrayImage[] = [refGray];
  const alignment = [{ index: 0, dx: 0, dy: 0, score: 1 }];
  for (let i = 1; i < cropped.length; i++) {
    const gray = rgbToGray(cropped[i]);
    const { shift } = alignToReference(refGray, gray);
    alignedRgb.push(shiftRgb(cropped[i], shift.dx, shift.dy));
    alignedGray.push(rgbToGray(alignedRgb[i]));
    alignment.push({ index: i, dx: shift.dx, dy: shift.dy, score: shift.score });
  }

  const sphere = options.sphere && roi
    ? {
        ...options.sphere,
        cx: options.sphere.cx * (prepared[0].width / images[0].width) - roi.x,
        cy: options.sphere.cy * (prepared[0].height / images[0].height) - roi.y,
        radius: options.sphere.radius * (prepared[0].width / images[0].width),
      }
    : options.sphere
      ? {
          ...options.sphere,
          cx: options.sphere.cx * (prepared[0].width / images[0].width),
          cy: options.sphere.cy * (prepared[0].height / images[0].height),
          radius: options.sphere.radius * (prepared[0].width / images[0].width),
        }
      : null;

  let lights: LightEstimate[];
  if (sphere) {
    lights = alignedGray.map((img) => lightFromSphere(img, sphere));
    // The sphere is only a light target. Filling it keeps its height from
    // dominating the plate reconstruction.
    for (let i = 0; i < alignedRgb.length; i++) {
      alignedRgb[i] = fillDisk(alignedRgb[i], sphere);
      alignedGray[i] = rgbToGray(alignedRgb[i]);
    }
  } else if (options.uncalibrated) {
    lights = lightsFromStack(alignedGray);
  } else if (options.lights && options.lights.length === alignedGray.length) {
    lights = options.lights.map((direction) => ({ direction, intensity: 1, source: "clock" }));
  } else {
    const hours = options.clockHours ?? alignedGray.map((_, i) => (i * 12) / alignedGray.length);
    lights = hours.map((hour) => ({
      direction: clockLight(hour, options.slantDeg ?? 50),
      intensity: 1,
      source: "clock",
    }));
  }

  const stereo = photometricStereo(alignedGray, alignedRgb, lights);
  const { width, height } = alignedGray[0];
  const flip = options.flipRelief ?? false;
  const rawHeight = integrateNormals(stereo.nx, stereo.ny, stereo.nz, width, height, flip);
  const heightMap = detrend(rawHeight, width, height);
  const sigma = Math.max(4, Math.min(width, height) / 18);
  const residual = localResidual(heightMap, width, height, sigma);
  const curvature = meanCurvature(stereo.nx, stereo.ny, width, height);
  const tolerances = options.tolerances ?? DEFAULT_TOLERANCES;
  const scale = options.scale ?? null;
  const ignore = sphere ? sphereMask(width, height, sphere) : null;
  const defects = detectDefects({
    width,
    height,
    residual,
    curvature,
    albedo: stereo.albedo,
    confidence: stereo.confidence,
    tolerances,
    scale,
    ignore,
  });
  const warnings = assessCapture(alignedGray, lights, alignment, Math.max(stereo.specularFraction, highlightFraction(alignedGray)));
  if (!scale) {
    warnings.push({
      code: "relative-depth",
      level: "info",
      message: "No scale calibration is set. Lengths are in pixels and depth is relative, not millimetres.",
    });
  }
  const notes = [
    "Normals come from robust photometric stereo after sRGB linearization.",
    "Height is integrated from those normals. Without a measured scale it is relative.",
    "Glossy and mirror surfaces violate the matte-surface assumption.",
  ];

  return {
    maps: {
      width,
      height,
      albedo: stereo.albedo,
      nx: stereo.nx,
      ny: stereo.ny,
      nz: stereo.nz,
      heightMap,
      curvature,
      residual,
      confidence: stereo.confidence,
      preview: alignedGray[0].data,
    },
    lights,
    defects,
    warnings,
    roughness: roughness(residual, scale?.mmPerPixel ?? null),
    grade: overallGrade(defects, tolerances),
    alignment,
    flipRelief: flip,
    notes,
  };
}

function fillDisk(img: RgbImage, sphere: SphereMark): RgbImage {
  const data = new Float32Array(img.data);
  const r = sphere.radius * 1.2;
  let sr = 0, sg = 0, sb = 0, count = 0;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const d = Math.hypot(x - sphere.cx, y - sphere.cy);
      if (d < r || d > r + 8) continue;
      const p = (y * img.width + x) * 3;
      sr += img.data[p]; sg += img.data[p + 1]; sb += img.data[p + 2];
      count++;
    }
  }
  const fill = count ? [sr / count, sg / count, sb / count] : [0.4, 0.4, 0.4];
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (Math.hypot(x - sphere.cx, y - sphere.cy) > r) continue;
      const p = (y * img.width + x) * 3;
      data[p] = fill[0]; data[p + 1] = fill[1]; data[p + 2] = fill[2];
    }
  }
  return { width: img.width, height: img.height, data };
}

function highlightFraction(images: GrayImage[]): number {
  const n = images[0].data.length;
  let hits = 0;
  for (let i = 0; i < n; i++) {
    const vals = images.map((im) => im.data[i]).sort((a, b) => a - b);
    const median = vals[Math.floor(vals.length / 2)];
    const max = vals[vals.length - 1];
    if (max > 0.9 || max - median > 0.18) hits++;
  }
  return hits / n;
}

function sphereMask(width: number, height: number, sphere: SphereMark): Uint8Array {
  const mask = new Uint8Array(width * height);
  const r = sphere.radius * 1.3;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((x - sphere.cx) ** 2 + (y - sphere.cy) ** 2 <= r * r) mask[y * width + x] = 1;
    }
  }
  return mask;
}

function downscale(img: RgbImage, maxSide: number): RgbImage {
  const side = Math.max(img.width, img.height);
  if (side <= maxSide) return { width: img.width, height: img.height, data: new Float32Array(img.data) };
  const scale = maxSide / side;
  return resizeRgb(img, Math.max(8, Math.round(img.width * scale)), Math.max(8, Math.round(img.height * scale)));
}

function scaleRoi(
  roi: { x: number; y: number; w: number; h: number },
  original: RgbImage,
  scaled: RgbImage,
) {
  const sx = scaled.width / original.width;
  const sy = scaled.height / original.height;
  const x = Math.max(0, Math.round(roi.x * sx));
  const y = Math.max(0, Math.round(roi.y * sy));
  const w = Math.min(scaled.width - x, Math.max(8, Math.round(roi.w * sx)));
  const h = Math.min(scaled.height - y, Math.max(8, Math.round(roi.h * sy)));
  return { x, y, w, h };
}

export function meanAngularError(
  nx: Float32Array,
  ny: Float32Array,
  nz: Float32Array,
  truth: { nx: Float32Array; ny: Float32Array; nz: Float32Array },
  margin = 4,
  width: number,
  height: number,
): number {
  let sum = 0;
  let count = 0;
  for (let y = margin; y < height - margin; y++) {
    for (let x = margin; x < width - margin; x++) {
      const i = y * width + x;
      const dot = nx[i] * truth.nx[i] + ny[i] * truth.ny[i] + nz[i] * truth.nz[i];
      const ang = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
      sum += ang;
      count++;
    }
  }
  return sum / count;
}
