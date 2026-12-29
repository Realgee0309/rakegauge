import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import {
  defaultLights,
  encodeSrgbRgb,
  makeAfterPlate,
  makeBeforePlate,
  makeCandidatePlate,
  makeDefectPlate,
  makeGoldenPlate,
  makeSphereScene,
  renderLambertian,
} from "../src/pipeline/render";
import type { RgbImage, Vec3 } from "../src/pipeline/types";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "samples");

function writePng(path: string, img: RgbImage) {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(encodeSrgbRgb(img));
  writeFileSync(path, PNG.sync.write(png));
}

function writeSet(
  id: string,
  title: string,
  images: RgbImage[],
  lights: Vec3[],
  extra: Record<string, unknown> = {},
) {
  const dir = join(root, id);
  mkdirSync(dir, { recursive: true });
  const files = images.map((img, i) => {
    const name = `${String(i + 1).padStart(2, "0")}.png`;
    writePng(join(dir, name), img);
    return name;
  });
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify(
      {
        id,
        title,
        kind: "physically-rendered-synthetic",
        license: "Generated for RakeGauge. Lambertian renders with known lights and known defects. Not a photograph.",
        width: images[0].width,
        height: images[0].height,
        slantDeg: 50,
        lights,
        files,
        ...extra,
      },
      null,
      2,
    ),
  );
}

mkdirSync(root, { recursive: true });
const lights = defaultLights(8, 50);
const size = 192;

writeSet(
  "anodized-plate",
  "Anodized plate with a scratch, a pit, a dent, and a printed mark",
  renderLambertian(makeDefectPlate(size), lights, { noise: 0.004, seed: 11 }).images,
  lights,
  {
    expectedDefects: [
      { kind: "scratch", x: 0.456, y: 0.338 },
      { kind: "pit", x: 0.775, y: 0.7 },
      { kind: "dent", x: 0.325, y: 0.738 },
    ],
  },
);

writeSet(
  "golden-housing",
  "Golden reference housing with a shared tooling mark",
  renderLambertian(makeGoldenPlate(size), lights, { noise: 0.003, seed: 12 }).images,
  lights,
);

writeSet(
  "candidate-housing",
  "Candidate housing with new scratch and pit",
  renderLambertian(makeCandidatePlate(size), lights, { noise: 0.003, seed: 13 }).images,
  lights,
);

writeSet(
  "before-repair",
  "Before: scratch and pit",
  renderLambertian(makeBeforePlate(size), lights, { noise: 0.003, seed: 14 }).images,
  lights,
);

writeSet(
  "after-wear",
  "After: lengthened scratch and a new dent",
  renderLambertian(makeAfterPlate(size), lights, { noise: 0.003, seed: 15 }).images,
  lights,
);

const sphere = makeSphereScene(size);
writeSet(
  "sphere-plate",
  "Defect plate with a matte reference sphere",
  renderLambertian(sphere.model, lights, { noise: 0.003, seed: 16 }).images,
  lights,
  { sphere: { ...sphere.sphere, kind: "matte" } },
);

writeSet(
  "glossy-plate",
  "Same plate rendered with strong specular highlights",
  renderLambertian(makeDefectPlate(size), lights, { noise: 0.003, specular: 0.85, seed: 17 }).images,
  lights,
);

writeFileSync(
  join(root, "index.json"),
  JSON.stringify(
    {
      sets: [
        "anodized-plate",
        "golden-housing",
        "candidate-housing",
        "before-repair",
        "after-wear",
        "sphere-plate",
        "glossy-plate",
      ],
    },
    null,
    2,
  ),
);

console.log("Wrote sample sets to", root);
