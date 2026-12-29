import { readFileSync, writeFileSync } from "node:fs";
import { PNG } from "pngjs";
import { inspectSet } from "../src/pipeline/inspect";
import type { RgbImage, Vec3 } from "../src/pipeline/types";

const dir = process.argv[2] ?? "/tmp/statuette";
const mode = process.argv[3] ?? "near";
const distance = Number(process.argv[4] ?? "412");

function loadRgb(path: string): RgbImage {
  const png = PNG.sync.read(readFileSync(path));
  const data = new Float32Array(png.width * png.height * 3);
  for (let i = 0, p = 0; i < png.width * png.height; i++, p += 4) {
    // Prepared frames are already linear, ambient-subtracted, and scaled.
    data[i * 3] = png.data[p] / 255;
    data[i * 3 + 1] = png.data[p + 1] / 255;
    data[i * 3 + 2] = png.data[p + 2] / 255;
  }
  return { width: png.width, height: png.height, data };
}

function loadMask(path: string, width: number, height: number): Uint8Array {
  const png = PNG.sync.read(readFileSync(path));
  if (png.width !== width || png.height !== height) throw new Error("Mask size does not match the frames.");
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) mask[i] = png.data[i * 4] > 127 ? 1 : 0;
  return mask;
}

const images = Array.from({ length: 8 }, (_, i) => loadRgb(`${dir}/light_${String(i + 1).padStart(2, "0")}.png`));
const mask = loadMask(`${dir}/mask.png`, images[0].width, images[0].height);

// Queau, Durix, and co. near-light statuette. Camera and lamps are the published calibration.
const K = { fx: 4092.66394, fy: 4097.97886, cx: 1244.12181, cy: 903.583729 };
const positions: Vec3[] = [
  [-219.43943851, -57.91766501, 517.00928674],
  [-206.71824311, -185.99611824, 402.10379566],
  [-218.39167732, 46.72715221, 397.54974817],
  [21.7910301, -159.96059542, 393.47259462],
  [2.38654997, 110.47140732, 348.24525605],
  [213.06887453, -181.94387134, 444.70325746],
  [216.88069956, 11.58623551, 452.36851286],
  [212.42660276, -79.20873898, 505.61836242],
];

let cx = 0, cy = 0, count = 0;
for (let y = 0; y < images[0].height; y++) {
  for (let x = 0; x < images[0].width; x++) {
    if (!mask[y * images[0].width + x]) continue;
    cx += x; cy += y; count++;
  }
}
cx /= count; cy /= count;
const center: Vec3 = [((cx - K.cx) / K.fx) * distance, ((cy - K.cy) / K.fy) * distance, distance];
const directional = positions.map((p) => {
  // Published calibration is +Z into the scene. Pipeline lights use +Z toward the camera.
  const v: Vec3 = [p[0] - center[0], p[1] - center[1], center[2] - p[2]];
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n] as Vec3;
});

const started = Date.now();
const result = inspectSet(images, {
  maxSide: 280,
  mask,
  lights: mode === "directional" ? directional : undefined,
  calibratedRig: mode === "near" ? { positionsMm: positions, ...K } : undefined,
  cameraDistanceMm: distance,
  uncalibrated: mode === "auto",
});
const elapsed = Date.now() - started;

const scale = Math.max(images[0].width, images[0].height) / 280;
const out = {
  mode,
  distance,
  width: result.maps.width,
  height: result.maps.height,
  sourceScale: scale,
  elapsedMs: elapsed,
  holdoutMae: result.holdoutMae,
  grade: result.grade,
  defects: result.defects.length,
  lights: result.lights.map((l) => l.direction),
  alignment: result.alignment,
  warnings: result.warnings.map((w) => w.message),
};
writeFileSync(`${dir}/result-${mode}.json`, JSON.stringify(out, null, 2));
writeFileSync(`${dir}/nx-${mode}.f32`, Buffer.from(result.maps.nx.buffer));
writeFileSync(`${dir}/ny-${mode}.f32`, Buffer.from(result.maps.ny.buffer));
writeFileSync(`${dir}/nz-${mode}.f32`, Buffer.from(result.maps.nz.buffer));
writeFileSync(`${dir}/height-${mode}.f32`, Buffer.from(result.maps.heightMap.buffer));
writeFileSync(`${dir}/albedo-${mode}.f32`, Buffer.from(result.maps.albedo.buffer));

// Preview normals.
const png = new PNG({ width: result.maps.width, height: result.maps.height });
for (let i = 0; i < result.maps.nx.length; i++) {
  png.data[i * 4] = Math.round((result.maps.nx[i] * 0.5 + 0.5) * 255);
  png.data[i * 4 + 1] = Math.round((result.maps.ny[i] * 0.5 + 0.5) * 255);
  png.data[i * 4 + 2] = Math.round((result.maps.nz[i] * 0.5 + 0.5) * 255);
  png.data[i * 4 + 3] = 255;
}
writeFileSync(`${dir}/normals-${mode}.png`, PNG.sync.write(png));
console.log(JSON.stringify({ mode, elapsed, holdoutMae: result.holdoutMae, size: [result.maps.width, result.maps.height], defects: result.defects.length }, null, 2));
