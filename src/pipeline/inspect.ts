import { estimateRigid } from "./align";
import { detectDefects, overallGrade } from "./defects";
import { cropRgb, resizeRgb, rgbToGray, warpRgb } from "./image";
import { detrend, integrateNormals, localResidual, meanCurvature, roughness } from "./integrate";
import { clockLight, lightFromSphere, lightsFromStack, type SphereMark } from "./lights";
import {
  clockLampPositions,
  depthFromHeight,
  lightFieldsFromDepth,
  lightFieldsFromScale,
  planeDepth,
  type CalibratedRig,
  type NearLampSetup,
} from "./near";
import { assessCapture } from "./quality";
import { holdoutResidual, photometricStereo } from "./stereo";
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
  nearLamp?: NearLampSetup | null;
  calibratedRig?: CalibratedRig | null;
  /** Working distance used with a calibrated rig, millimetres. */
  cameraDistanceMm?: number;
  mask?: Uint8Array | null;
}

export function inspectSet(images: RgbImage[], options: InspectOptions = {}): InspectionResult {
  if (images.length < 3) {
    throw new Error("At least three images from different light directions are required.");
  }
  const maxSide = options.maxSide ?? 320;
  // Provided directions and a marked sphere already describe the lamps.
  // Equalizing those frames by a bright percentile rescales one lamp against
  // another. On the DiLiGenT ball that raised mean normal error from about
  // 3 degrees to about 45 degrees. Clock, uncalibrated, and near-lamp captures
  // still equalize when one shot is clearly brighter.
  const calibratedLights = Boolean(
    options.sphere || (options.lights && options.lights.length === images.length),
  );
  const equalized = calibratedLights
    ? images.map((img) => ({ width: img.width, height: img.height, data: new Float32Array(img.data) }))
    : equalizeFrames(images);
  const didEqualize = !calibratedLights && equalized.some((img, index) => brightnessChanged(img, images[index]));
  const prepared = equalized.map((img) => downscale(img, maxSide));
  const roi = options.roi ? scaleRoi(options.roi, images[0], prepared[0]) : null;
  const cropped = roi
    ? prepared.map((img) => cropRgb(img, roi.x, roi.y, roi.w, roi.h))
    : prepared;
  const rig = options.calibratedRig
    ? scaleRig(options.calibratedRig, images[0], prepared[0], roi)
    : null;
  const runOptions = rig ? { ...options, calibratedRig: rig } : options;

  const refGray = rgbToGray(cropped[0]);
  const alignedRgb: RgbImage[] = [cropped[0]];
  const alignedGray: GrayImage[] = [refGray];
  const alignment = [{ index: 0, dx: 0, dy: 0, angleDeg: 0, score: 1 }];
  for (let i = 1; i < cropped.length; i++) {
    const gray = rgbToGray(cropped[i]);
    const rigid = estimateRigid(refGray, gray);
    const shift = Math.hypot(rigid.dx, rigid.dy);
    // A braced camera does not need a sub-pixel warp, and a weak correlation
    // from a different lamp direction is not evidence that the part moved.
    const apply = rigid.score >= 0.18 && (shift >= 0.35 || Math.abs(rigid.angleDeg) >= 0.2);
    if (apply) {
      alignedRgb.push(warpRgb(cropped[i], rigid.dx, rigid.dy, rigid.angleDeg));
      alignedGray.push(rgbToGray(alignedRgb[i]));
    } else {
      alignedRgb.push(cropped[i]);
      alignedGray.push(gray);
    }
    alignment.push({
      index: i,
      dx: apply ? rigid.dx : 0,
      dy: apply ? rigid.dy : 0,
      angleDeg: apply ? rigid.angleDeg : 0,
      score: rigid.score,
    });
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
  let lightMode: InspectionResult["lightMode"] = "clock";
  if (sphere) {
    lightMode = "sphere";
    lights = alignedGray.map((img) => lightFromSphere(img, sphere));
    // The sphere is only a light target. Filling it keeps its height from
    // dominating the plate reconstruction.
    for (let i = 0; i < alignedRgb.length; i++) {
      alignedRgb[i] = fillDisk(alignedRgb[i], sphere);
      alignedGray[i] = rgbToGray(alignedRgb[i]);
    }
  } else if (options.uncalibrated) {
    lights = lightsFromStack(alignedGray);
    lightMode = "uncalibrated";
  } else if (rig && rig.positionsMm.length === alignedGray.length) {
    lights = rig.positionsMm.map(() => ({
      direction: [0, 0, 1],
      intensity: 1,
      source: "near-lamp" as const,
    }));
    lightMode = "near-lamp";
  } else if (options.nearLamp) {
    lights = alignedGray.map(() => ({ direction: [0, 0, 1], intensity: 1, source: "near-lamp" as const }));
    lightMode = "near-lamp";
  } else if (options.lights && options.lights.length === alignedGray.length) {
    lights = options.lights.map((direction) => ({ direction, intensity: 1, source: "clock" }));
    lightMode = "provided";
  } else {
    const hours = options.clockHours ?? alignedGray.map((_, i) => (i * 12) / alignedGray.length);
    lights = hours.map((hour) => ({
      direction: clockLight(hour, options.slantDeg ?? 50),
      intensity: 1,
      source: "clock",
    }));
  }

  const { width, height } = alignedGray[0];
  const hours = options.clockHours ?? alignedGray.map((_, i) => (i * 12) / alignedGray.length);
  let lightFields = buildLightFields(runOptions, hours, width, height, null);
  if (lightFields) {
    lights = meanDirections(lightFields);
  }
  let stereo = photometricStereo(alignedGray, alignedRgb, lights, { lightFields: lightFields ?? undefined });
  const flip = options.flipRelief ?? false;
  let rawHeight = integrateNormals(stereo.nx, stereo.ny, stereo.nz, width, height, flip);
  let heightMap = detrend(rawHeight, width, height);
  if (lightFields && (options.nearLamp || rig)) {
    lightFields = buildLightFields(runOptions, hours, width, height, heightMap);
    if (lightFields) {
      lights = meanDirections(lightFields);
      stereo = photometricStereo(alignedGray, alignedRgb, lights, { lightFields });
      rawHeight = integrateNormals(stereo.nx, stereo.ny, stereo.nz, width, height, flip);
      heightMap = detrend(rawHeight, width, height);
    }
  }
  const sigma = Math.max(4, Math.min(width, height) / 18);
  const residual = localResidual(heightMap, width, height, sigma);
  const curvature = meanCurvature(stereo.nx, stereo.ny, width, height);
  const tolerances = options.tolerances ?? DEFAULT_TOLERANCES;
  const scale = options.scale ?? null;
  const scaledMask = options.mask ? scaleMask(options.mask, images[0], prepared[0], alignedGray[0], roi) : null;
  const ignore = mergeIgnore(sphere ? sphereMask(width, height, sphere) : null, scaledMask);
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
  const holdout = holdoutResidual(
    alignedGray,
    lights,
    stereo.nx,
    stereo.ny,
    stereo.nz,
    stereo.albedo,
    lightFields ?? undefined,
  );
  const notes = [
    "Normals come from robust photometric stereo after sRGB linearization.",
    ...(didEqualize ? ["Each frame was scaled by its own bright percentile so a lamp that is brighter in one shot does not tilt the normals."] : []),
    "Height is integrated from those normals. Without a measured scale it is relative.",
    "Glossy and mirror surfaces violate the matte-surface assumption.",
    `Hold-out photometric residual is ${holdout.mae.toFixed(3)}. A lower value means the recovered normals predict the photos more closely. It is not a depth accuracy.`,
  ];
  if (lightMode === "near-lamp") {
    notes.push("Near-lamp mode uses lamp positions, not a single direction. Depth is still relative unless a scale was entered.");
  }
  if (lightMode === "uncalibrated") {
    notes.push("Automatic light directions carry a bas-relief ambiguity. Treat them as a check, not as a calibrated measurement.");
  }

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
    holdoutMae: holdout.mae,
    holdoutMap: holdout.map,
    lightMode,
  };
}

function buildLightFields(
  options: InspectOptions,
  hours: number[],
  width: number,
  height: number,
  heightMap: Float32Array | null,
): Vec3[][] | null {
  if (options.calibratedRig) {
    const distance = options.cameraDistanceMm ?? medianLampZ(options.calibratedRig.positionsMm);
    const mmPerPixel = options.scale?.mmPerPixel ?? distance / Math.max(options.calibratedRig.fx, 1);
    const depth = heightMap
      ? depthFromHeight(heightMap, distance, mmPerPixel)
      : planeDepth(width * height, distance);
    return lightFieldsFromDepth(options.calibratedRig.positionsMm, width, height, depth, options.calibratedRig);
  }
  if (options.nearLamp) {
    const positions = clockLampPositions(hours, options.nearLamp);
    const depth = heightMap
      ? depthFromHeight(heightMap, options.nearLamp.cameraDistanceMm, options.nearLamp.mmPerPixel)
      : planeDepth(width * height, options.nearLamp.cameraDistanceMm);
    return lightFieldsFromScale(positions, width, height, depth, options.nearLamp.mmPerPixel);
  }
  return null;
}

function medianLampZ(positions: Vec3[]): number {
  const zs = positions.map((p) => p[2]).sort((a, b) => a - b);
  return Math.max(50, (zs[Math.floor(zs.length / 2)] ?? 400) + 80);
}

function meanDirections(fields: Vec3[][]): LightEstimate[] {
  return fields.map((field) => {
    let x = 0, y = 0, z = 0;
    const step = Math.max(1, Math.floor(field.length / 400));
    let n = 0;
    for (let i = 0; i < field.length; i += step) {
      x += field[i][0];
      y += field[i][1];
      z += field[i][2];
      n++;
    }
    const len = Math.hypot(x, y, z) || 1;
    return { direction: [x / len, y / len, z / len], intensity: 1, source: "near-lamp" };
  });
}

function scaleRig(
  rig: CalibratedRig,
  original: RgbImage,
  prepared: RgbImage,
  roi: { x: number; y: number; w: number; h: number } | null,
): CalibratedRig {
  const sx = prepared.width / original.width;
  const sy = prepared.height / original.height;
  return {
    positionsMm: rig.positionsMm,
    fx: rig.fx * sx,
    fy: rig.fy * sy,
    cx: rig.cx * sx - (roi?.x ?? 0),
    cy: rig.cy * sy - (roi?.y ?? 0),
  };
}

function scaleMask(
  mask: Uint8Array,
  original: RgbImage,
  prepared: RgbImage,
  scaled: GrayImage,
  roi: { x: number; y: number; w: number; h: number } | null,
): Uint8Array {
  const out = new Uint8Array(scaled.width * scaled.height);
  for (let y = 0; y < scaled.height; y++) {
    for (let x = 0; x < scaled.width; x++) {
      const px = (roi ? roi.x + x : x) + 0.5;
      const py = (roi ? roi.y + y : y) + 0.5;
      const sx = Math.min(original.width - 1, Math.floor((px * original.width) / prepared.width));
      const sy = Math.min(original.height - 1, Math.floor((py * original.height) / prepared.height));
      out[y * scaled.width + x] = mask[sy * original.width + sx] ? 1 : 0;
    }
  }
  return out;
}

function mergeIgnore(sphere: Uint8Array | null, mask: Uint8Array | null): Uint8Array | null {
  if (!sphere && !mask) return null;
  const n = (sphere ?? mask)!.length;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const outside = mask ? mask[i] === 0 : false;
    out[i] = outside || sphere?.[i] ? 1 : 0;
  }
  return out;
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

function equalizeFrames(images: RgbImage[]): RgbImage[] {
  const brights = images.map((img) => brightPercentile(img));
  const hi = Math.max(...brights);
  const lo = Math.min(...brights);
  // Leave a evenly lit set alone. Scale only when one lamp shot is clearly brighter.
  if (lo < 1e-4 || hi / lo < 1.18) {
    return images.map((img) => ({ width: img.width, height: img.height, data: new Float32Array(img.data) }));
  }
  const target = brights.slice().sort((a, b) => a - b)[Math.floor(brights.length / 2)] ?? hi;
  return images.map((img, index) => {
    const gain = brights[index] > 1e-4 ? target / brights[index] : 1;
    const data = new Float32Array(img.data.length);
    for (let i = 0; i < data.length; i++) data[i] = Math.min(1.4, img.data[i] * gain);
    return { width: img.width, height: img.height, data };
  });
}

function brightnessChanged(a: RgbImage, b: RgbImage): boolean {
  const n = Math.min(a.data.length, b.data.length);
  for (let i = 0; i < n; i += 97) {
    if (Math.abs(a.data[i] - b.data[i]) > 1e-6) return true;
  }
  return false;
}

function brightPercentile(img: RgbImage): number {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor((img.width * img.height) / 4000));
  for (let i = 0; i < img.width * img.height; i += step) {
    const p = i * 3;
    sample.push(0.2126 * img.data[p] + 0.7152 * img.data[p + 1] + 0.0722 * img.data[p + 2]);
  }
  sample.sort((a, b) => a - b);
  // The 98th percentile follows the lit subject. The 95th percentile on a small
  // object can sit on a moving highlight and must not be treated as lamp power.
  return sample[Math.floor(sample.length * 0.98)] ?? 0;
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
