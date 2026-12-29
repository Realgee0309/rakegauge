import { estimateRigid } from "./align";
import { warpGray } from "./image";
import type { Defect, InspectionMaps } from "./types";

export interface CompareResult {
  dx: number;
  dy: number;
  residual: Float32Array;
  newDefects: Defect[];
  shared: number;
  notes: string[];
}

/** Compare a candidate reconstruction with a golden reference part. */
export function compareToReference(reference: InspectionMaps, candidate: InspectionMaps, candidateDefects: Defect[]): CompareResult {
  const refGray = heightAsGray(reference);
  const candGray = heightAsGray(candidate);
  const shift = estimateRigid(refGray, candGray);
  const aligned = warpGray(
    { width: candidate.width, height: candidate.height, data: candidate.residual },
    shift.dx,
    shift.dy,
    shift.angleDeg,
  );
  const residual = new Float32Array(reference.residual.length);
  for (let i = 0; i < residual.length; i++) residual[i] = aligned.data[i] - reference.residual[i];

  const newDefects: Defect[] = [];
  let shared = 0;
  for (const d of candidateDefects) {
    if (d.kind === "texture") continue;
    const x = Math.round(d.cx - shift.dx);
    const y = Math.round(d.cy - shift.dy);
    if (x < 0 || y < 0 || x >= reference.width || y >= reference.height) {
      newDefects.push({ ...d, reasons: [...d.reasons, "Outside the reference frame after alignment."] });
      continue;
    }
    const i = y * reference.width + x;
    const delta = Math.abs(residual[i]);
    const refDepth = Math.max(0, -reference.residual[i]);
    if (delta < 0.25 && refDepth > 0.2) shared++;
    else if (delta >= 0.28 || d.depthRel > refDepth + 0.25) newDefects.push(d);
    else shared++;
  }
  return {
    dx: shift.dx,
    dy: shift.dy,
    residual,
    newDefects,
    shared,
    notes: [
      "Comparison subtracts the reference residual after rotation and translation alignment.",
      "Shared tooling marks that appear on both parts are not reported as new damage.",
      "Depth remains relative unless both captures used the same scale.",
    ],
  };
}

function heightAsGray(maps: InspectionMaps) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < maps.heightMap.length; i++) {
    min = Math.min(min, maps.heightMap[i]);
    max = Math.max(max, maps.heightMap[i]);
  }
  const data = new Float32Array(maps.heightMap.length);
  const span = max - min || 1;
  for (let i = 0; i < data.length; i++) data[i] = (maps.heightMap[i] - min) / span;
  return { width: maps.width, height: maps.height, data };
}
