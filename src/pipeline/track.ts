import type { Defect } from "./types";

export type TrackStatus = "new" | "worsened" | "unchanged" | "resolved";

export interface TrackedDefect {
  status: TrackStatus;
  before: Defect | null;
  after: Defect | null;
  note: string;
}

export function trackDefects(before: Defect[], after: Defect[], matchPx = 28): TrackedDefect[] {
  const prev = before.filter((d) => d.kind !== "texture");
  const next = after.filter((d) => d.kind !== "texture");
  const used = new Set<string>();
  const rows: TrackedDefect[] = [];

  for (const a of next) {
    let best: Defect | null = null;
    let bestD = matchPx;
    for (const b of prev) {
      if (used.has(b.id)) continue;
      const d = Math.hypot(a.cx - b.cx, a.cy - b.cy);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    if (!best) {
      rows.push({ status: "new", before: null, after: a, note: "No matching defect on the earlier inspection." });
      continue;
    }
    used.add(best.id);
    const grew = a.lengthPx > best.lengthPx * 1.15 || a.depthRel > best.depthRel * 1.2 || a.areaPx > best.areaPx * 1.25;
    rows.push({
      status: grew ? "worsened" : "unchanged",
      before: best,
      after: a,
      note: grew
        ? `Matched within ${bestD.toFixed(1)} px and grew in length, area, or depth.`
        : `Matched within ${bestD.toFixed(1)} px. Size stayed within the tracking tolerance.`,
    });
  }
  for (const b of prev) {
    if (!used.has(b.id)) {
      rows.push({ status: "resolved", before: b, after: null, note: "Present earlier and not found on the later inspection." });
    }
  }
  return rows;
}
