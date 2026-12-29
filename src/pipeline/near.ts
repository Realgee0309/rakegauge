import { normalize } from "./lights";
import type { Vec3 } from "./types";

export interface NearLampSetup {
  cameraDistanceMm: number;
  lampDistanceMm: number;
  slantDeg: number;
  mmPerPixel: number;
}

export interface CalibratedRig {
  positionsMm: Vec3[];
  fx: number;
  fy: number;
  cx: number;
  cy: number;
}

/** Lamp positions for a clock capture. Camera at the origin, +Z toward the part. */
export function clockLampPositions(hours: number[], setup: NearLampSetup): Vec3[] {
  const slant = (setup.slantDeg * Math.PI) / 180;
  return hours.map((hour) => {
    const theta = ((hour % 12) / 12) * Math.PI * 2;
    const towardLampX = Math.sin(theta) * Math.sin(slant);
    const towardLampY = -Math.cos(theta) * Math.sin(slant);
    const towardLampZ = Math.cos(slant);
    return [
      towardLampX * setup.lampDistanceMm,
      towardLampY * setup.lampDistanceMm,
      setup.cameraDistanceMm - towardLampZ * setup.lampDistanceMm,
    ];
  });
}

export function planeDepth(count: number, distanceMm: number): Float32Array {
  const depth = new Float32Array(count);
  depth.fill(distanceMm);
  return depth;
}

export function depthFromHeight(
  heightMap: Float32Array,
  cameraDistanceMm: number,
  mmPerPixel: number,
): Float32Array {
  const depth = new Float32Array(heightMap.length);
  for (let i = 0; i < depth.length; i++) {
    depth[i] = Math.max(1, cameraDistanceMm - heightMap[i] * mmPerPixel);
  }
  return depth;
}

/** Direction from each surface point toward each lamp. */
export function lightFieldsFromDepth(
  positionsMm: Vec3[],
  width: number,
  height: number,
  depthMm: Float32Array,
  intrinsics: { fx: number; fy: number; cx: number; cy: number },
): Vec3[][] {
  return positionsMm.map((lamp) => {
    const field: Vec3[] = new Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const z = Math.max(1, depthMm[i]);
        const X = ((x - intrinsics.cx) / intrinsics.fx) * z;
        const Y = ((y - intrinsics.cy) / intrinsics.fy) * z;
        field[i] = normalize([lamp[0] - X, lamp[1] - Y, z - lamp[2]]);
      }
    }
    return field;
  });
}

/** Orthographic-style field used when only a scale and working distance are known. */
export function lightFieldsFromScale(
  positionsMm: Vec3[],
  width: number,
  height: number,
  depthMm: Float32Array,
  mmPerPixel: number,
): Vec3[][] {
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  return positionsMm.map((lamp) => {
    const field: Vec3[] = new Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const X = (x - cx) * mmPerPixel;
        const Y = (y - cy) * mmPerPixel;
        const z = depthMm[i];
        field[i] = normalize([lamp[0] - X, lamp[1] - Y, z - lamp[2]]);
      }
    }
    return field;
  });
}
