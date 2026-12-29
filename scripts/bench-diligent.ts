import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { inspectSet } from "../src/pipeline/inspect";
import type { RgbImage, Vec3 } from "../src/pipeline/types";

const root = process.argv[2] ?? "/tmp/bench/diligent-frames";
const outDir = process.argv[3] ?? "/tmp/bench/diligent-rakegauge";
mkdirSync(outDir, { recursive: true });

function loadFrame(path: string, width: number, height: number): RgbImage {
  const buf = readFileSync(path);
  const data = new Float32Array(buf.buffer, buf.byteOffset, width * height * 3);
  return { width, height, data: new Float32Array(data) };
}

const objects = [
  "ballPNG",
  "bearPNG",
  "buddhaPNG",
  "catPNG",
  "cowPNG",
  "gobletPNG",
  "harvestPNG",
  "pot1PNG",
  "pot2PNG",
  "readingPNG",
];

const summary: Record<string, unknown> = {};
for (const name of objects) {
  const dir = `${root}/${name}`;
  const [w, h] = readFileSync(`${dir}/meta.txt`, "utf8").trim().split(/\s+/).map(Number);
  const images = Array.from({ length: 8 }, (_, i) =>
    loadFrame(`${dir}/light_${String(i + 1).padStart(2, "0")}.f32`, w, h),
  );
  const maskBuf = readFileSync(`${dir}/mask.u8`);
  const mask = new Uint8Array(maskBuf.buffer, maskBuf.byteOffset, w * h);
  const rawLights = readFileSync(`${dir}/lights.txt`, "utf8")
    .trim()
    .split(/\n/)
    .map((line) => line.trim().split(/\s+/).map(Number));
  // DiLiGenT: x right, y up, z toward the camera.
  // RakeGauge image frame: x right, y down, z toward the camera.
  const lights: Vec3[] = rawLights.map((v) => [v[0], -v[1], v[2]]);
  const started = Date.now();
  const result = inspectSet(images, {
    lights,
    mask,
    maxSide: Math.max(w, h),
  });
  const elapsed = Date.now() - started;
  const nx = Buffer.from(result.maps.nx.buffer);
  const ny = Buffer.from(result.maps.ny.buffer);
  const nz = Buffer.from(result.maps.nz.buffer);
  writeFileSync(`${outDir}/${name}-nx.f32`, nx);
  writeFileSync(`${outDir}/${name}-ny.f32`, ny);
  writeFileSync(`${outDir}/${name}-nz.f32`, nz);
  summary[name] = {
    width: result.maps.width,
    height: result.maps.height,
    elapsedMs: elapsed,
    holdoutMae: result.holdoutMae,
    source: [w, h],
  };
  console.log(name, summary[name]);
}
writeFileSync(`${outDir}/summary.json`, JSON.stringify(summary, null, 2));
