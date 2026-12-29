import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { srgbToLinear } from "../src/pipeline/image";
import { inspectSet } from "../src/pipeline/inspect";
import type { RgbImage, Vec3 } from "../src/pipeline/types";

function loadSet(id: string): { images: RgbImage[]; lights: Vec3[] } {
  const dir = join("public", "samples", id);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as {
    files: string[];
    lights: Vec3[];
  };
  const images = manifest.files.map((file) => {
    const png = PNG.sync.read(readFileSync(join(dir, file)));
    const data = new Float32Array(png.width * png.height * 3);
    for (let i = 0; i < png.width * png.height; i++) {
      data[i * 3] = srgbToLinear(png.data[i * 4]);
      data[i * 3 + 1] = srgbToLinear(png.data[i * 4 + 1]);
      data[i * 3 + 2] = srgbToLinear(png.data[i * 4 + 2]);
    }
    return { width: png.width, height: png.height, data };
  });
  return { images, lights: manifest.lights };
}

describe("built-in samples", () => {
  it("finds the labeled defects on the anodized plate sample", () => {
    const { images, lights } = loadSet("anodized-plate");
    const result = inspectSet(images, { lights, maxSide: 192 });
    const shape = result.defects.filter((d) => d.kind !== "texture");
    const w = result.maps.width;
    const h = result.maps.height;
    const hit = (kind: string, nx: number, ny: number) =>
      shape.some((d) => d.kind === kind && Math.hypot(d.cx / w - nx, d.cy / h - ny) < 0.12);
    expect(hit("scratch", 0.456, 0.338)).toBe(true);
    expect(hit("pit", 0.775, 0.7)).toBe(true);
    expect(hit("dent", 0.325, 0.738)).toBe(true);
  });
});
