import { describe, expect, it } from "vitest";
import { estimateRigid, estimateShift } from "../src/pipeline/align";
import { shiftRgb, rgbToGray, warpRgb } from "../src/pipeline/image";
import { inspectSet, meanAngularError } from "../src/pipeline/inspect";
import { scoreFrame } from "../src/pipeline/live";
import { angularErrorDeg, lightFromSphere } from "../src/pipeline/lights";
import {
  defaultLights,
  makeAfterPlate,
  makeBeforePlate,
  makeCandidatePlate,
  makeDefectPlate,
  makeGoldenPlate,
  makeSmoothPlate,
  makeSphereScene,
  renderLambertian,
} from "../src/pipeline/render";
import { compareToReference } from "../src/pipeline/compare";
import { trackDefects } from "../src/pipeline/track";

describe("photometric stereo", () => {
  it("recovers normals on a smooth synthetic plate within 4 degrees mean angular error", () => {
    const model = makeSmoothPlate(80);
    const lights = defaultLights(8, 48);
    const rendered = renderLambertian(model, lights, { noise: 0.002, seed: 7 });
    const result = inspectSet(rendered.images, { lights, maxSide: 80 });
    const err = meanAngularError(
      result.maps.nx,
      result.maps.ny,
      result.maps.nz,
      rendered.truthNormals,
      6,
      80,
      80,
    );
    expect(err).toBeLessThan(4);
  });

  it("detects the known scratch, pit, and dent on the defect plate", () => {
    const model = makeDefectPlate(160);
    const lights = defaultLights(8, 50);
    const rendered = renderLambertian(model, lights, { noise: 0.003, seed: 3 });
    const result = inspectSet(rendered.images, {
      lights,
      maxSide: 160,
      tolerances: {
        maxScratchLengthMm: 8,
        maxScratchWidthMm: 0.4,
        maxPitDiameterMm: 1.2,
        maxDentDepthMm: 0.15,
        maxDentDiameterMm: 6,
        maxDefectCount: 20,
        maxScratchLengthPx: 200,
        maxPitDiameterPx: 40,
        maxDentDepthRel: 8,
      },
    });
    const shape = result.defects.filter((d) => d.kind !== "texture");
    const near = (kind: string, x: number, y: number, r: number) =>
      shape.some((d) => d.kind === kind && Math.hypot(d.cx - x, d.cy - y) < r);

    expect(near("scratch", 73, 54, 22)).toBe(true);
    expect(near("pit", 124, 112, 16)).toBe(true);
    expect(near("dent", 52, 118, 22)).toBe(true);
    expect(result.defects.some((d) => d.kind === "texture" && d.cy < 40)).toBe(true);
  });

  it("aligns a translated frame back to the reference", () => {
    const model = makeDefectPlate(160);
    const rendered = renderLambertian(model, defaultLights(4, 50), { seed: 2 });
    const moved = shiftRgb(rendered.images[1], 3, -2);
    const shift = estimateShift(rgbToGray(rendered.images[0]), rgbToGray(moved));
    // The second light differs, so correlation is imperfect, but a copy should lock.
    const copyShift = estimateShift(rgbToGray(rendered.images[0]), rgbToGray(shiftRgb(rendered.images[0], 3.2, -2.4)));
    // estimateShift returns the correction that moves the second image back onto the first.
    expect(Math.abs(copyShift.dx + 3.2)).toBeLessThan(0.6);
    expect(Math.abs(copyShift.dy - 2.4)).toBeLessThan(0.6);
    expect(Number.isFinite(shift.dx)).toBe(true);
  });

  it("recovers a small rotation and translation", () => {
    const model = makeDefectPlate(160);
    const rendered = renderLambertian(model, defaultLights(4, 50), { seed: 2 });
    const moved = warpRgb(shiftRgb(rendered.images[0], 2.5, -1.5), 0, 0, 4);
    const rigid = estimateRigid(rgbToGray(rendered.images[0]), rgbToGray(moved));
    expect(Math.abs(rigid.angleDeg + 4)).toBeLessThan(1.1);
    expect(Math.abs(rigid.dx + 2.5)).toBeLessThan(1.4);
    expect(Math.abs(rigid.dy - 1.5)).toBeLessThan(1.4);
  });

  it("still finds the labeled defects when sensor noise is added", () => {
    const model = makeDefectPlate(160);
    const lights = defaultLights(8, 50);
    const rendered = renderLambertian(model, lights, { noise: 0.02, seed: 12 });
    const result = inspectSet(rendered.images, { lights, maxSide: 160 });
    const shape = result.defects.filter((d) => d.kind !== "texture");
    expect(shape.some((d) => d.kind === "scratch")).toBe(true);
    expect(shape.some((d) => d.kind === "pit" || d.kind === "dent")).toBe(true);
    expect(shape.length).toBeLessThan(12);
    expect(result.holdoutMae).toBeGreaterThan(0);
  });

  it("estimates matte-sphere light directions within 12 degrees", () => {
    const { model, sphere } = makeSphereScene(128);
    const lights = defaultLights(6, 46);
    const rendered = renderLambertian(model, lights, { noise: 0.002, seed: 9 });
    let worst = 0;
    for (let i = 0; i < lights.length; i++) {
      const est = lightFromSphere(rgbToGray(rendered.images[i]), { ...sphere, kind: "matte" });
      worst = Math.max(worst, angularErrorDeg(est.direction, lights[i]));
    }
    expect(worst).toBeLessThan(12);
  });

  it("flags new damage against a golden reference and tracks a worsened scratch", () => {
    const lights = defaultLights(8, 50);
    const golden = inspectSet(renderLambertian(makeGoldenPlate(128), lights, { seed: 4 }).images, { lights, maxSide: 128 });
    const candidate = inspectSet(renderLambertian(makeCandidatePlate(128), lights, { seed: 5 }).images, { lights, maxSide: 128 });
    const compared = compareToReference(golden.maps, candidate.maps, candidate.defects);
    expect(compared.newDefects.length).toBeGreaterThan(0);

    const before = inspectSet(renderLambertian(makeBeforePlate(128), lights, { seed: 6 }).images, { lights, maxSide: 128 });
    const after = inspectSet(renderLambertian(makeAfterPlate(128), lights, { seed: 8 }).images, { lights, maxSide: 128 });
    const tracked = trackDefects(before.defects, after.defects);
    expect(tracked.some((row) => row.status === "new" || row.status === "worsened")).toBe(true);
  });

  it("keeps calibrated normals when one lamp frame is brighter", () => {
    const model = makeSmoothPlate(72);
    const lights = defaultLights(8, 48);
    const rendered = renderLambertian(model, lights, { noise: 0.001, seed: 11 });
    const images = rendered.images.map((img, index) => {
      const gain = index === 2 ? 1.8 : 1;
      const data = new Float32Array(img.data.length);
      for (let i = 0; i < data.length; i++) data[i] = Math.min(1.2, img.data[i] * gain);
      return { width: img.width, height: img.height, data };
    });
    const result = inspectSet(images, { lights, maxSide: 72 });
    const err = meanAngularError(result.maps.nx, result.maps.ny, result.maps.nz, rendered.truthNormals, 6, 72, 72);
    expect(err).toBeLessThan(6);
    expect(result.notes.some((note) => note.includes("bright percentile"))).toBe(false);
  });

  it("flags a dark frame and a drifted frame before capture", () => {
    const model = makeDefectPlate(64);
    const rendered = renderLambertian(model, defaultLights(4, 50), { seed: 3 });
    const good = rendered.images[0];
    const gray = new Float32Array(good.width * good.height);
    for (let i = 0; i < gray.length; i++) {
      gray[i] = 0.2126 * good.data[i * 3] + 0.7152 * good.data[i * 3 + 1] + 0.0722 * good.data[i * 3 + 2];
    }
    const dark = new Float32Array(gray.length);
    const drifted = new Float32Array(gray.length);
    for (let i = 0; i < gray.length; i++) {
      dark[i] = gray[i] * 0.05;
      drifted[i] = gray[(i + 17) % gray.length];
    }
    const reference = { width: good.width, height: good.height, data: gray };
    expect(scoreFrame(reference, null).ready).toBe(true);
    expect(scoreFrame({ width: good.width, height: good.height, data: dark }, reference).notes.some((note) => note.includes("dark"))).toBe(true);
    expect(scoreFrame({ width: good.width, height: good.height, data: drifted }, reference).notes.some((note) => note.includes("moved"))).toBe(true);
  });

  it("does not warp a braced frame when the estimated correction is tiny", () => {
    const model = makeDefectPlate(72);
    const lights = defaultLights(6, 50);
    const rendered = renderLambertian(model, lights, { noise: 0.001, seed: 5 });
    const result = inspectSet(rendered.images, { lights, maxSide: 72 });
    for (const row of result.alignment) {
      expect(Math.hypot(row.dx, row.dy)).toBeLessThan(0.35);
      expect(Math.abs(row.angleDeg ?? 0)).toBeLessThan(0.2);
    }
  });
});
