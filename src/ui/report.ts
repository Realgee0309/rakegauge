import type { InspectionResult, ScaleCalibration, Tolerances } from "../pipeline/types";

export function buildReportHtml(args: {
  partName: string;
  result: InspectionResult;
  tolerances: Tolerances;
  scale: ScaleCalibration | null;
  mapPng: string;
}): string {
  const { partName, result, tolerances, scale, mapPng } = args;
  const rows = result.defects
    .map((d) => {
      const length = d.lengthMm != null ? `${d.lengthMm.toFixed(2)} mm` : `${d.lengthPx.toFixed(1)} px`;
      const width = d.widthMm != null ? `${d.widthMm.toFixed(2)} mm` : `${d.widthPx.toFixed(1)} px`;
      const depth = d.depthMm != null ? `${d.depthMm.toFixed(3)} mm` : d.depthRel.toFixed(2);
      return `<tr><td>${d.id}</td><td>${d.kind}</td><td>${length}</td><td>${width}</td><td>${depth}</td><td>${d.grade}</td><td>${escapeHtml(d.reasons.join(" ") || "Within tolerance")}</td></tr>`;
    })
    .join("");
  const warnings = result.warnings.map((w) => `<li>${escapeHtml(w.message)}</li>`).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>RakeGauge report — ${escapeHtml(partName)}</title>
<style>
  body { font: 14px/1.45 "IBM Plex Sans", sans-serif; color: #24211c; margin: 32px; }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 4px; }
  table { border-collapse: collapse; width: 100%; margin-top: 16px; }
  th, td { border-bottom: 1px solid #c9c2b2; text-align: left; padding: 6px 8px; font-variant-numeric: tabular-nums; }
  img { max-width: 420px; border: 1px solid #c9c2b2; }
  .note { color: #5c574e; }
</style></head><body>
  <h1>RakeGauge inspection report</h1>
  <p>${escapeHtml(partName)} · grade <strong>${result.grade}</strong> · ${new Date().toISOString()}</p>
  <p class="note">Depth is ${scale ? `scaled at ${scale.mmPerPixel.toFixed(4)} mm/px (${escapeHtml(scale.label)})` : "relative. No scale calibration was applied"}.</p>
  <p>Roughness Sa ${result.roughness.sa.toFixed(3)} ${result.roughness.unit}, Sq ${result.roughness.sq.toFixed(3)} ${result.roughness.unit}.</p>
  <img src="${mapPng}" alt="Defect map">
  <h2>Tolerances</h2>
  <p>Scratch length ${tolerances.maxScratchLengthMm} mm, pit diameter ${tolerances.maxPitDiameterMm} mm, dent depth ${tolerances.maxDentDepthMm} mm, defect count ${tolerances.maxDefectCount}.</p>
  <h2>Defects</h2>
  <table><thead><tr><th>ID</th><th>Kind</th><th>Length</th><th>Width</th><th>Depth</th><th>Grade</th><th>Notes</th></tr></thead><tbody>${rows}</tbody></table>
  <h2>Capture notes</h2>
  <ul>${warnings}</ul>
  <p class="note">Photometric stereo reconstructs surface orientation from several lights. Glossy and mirror surfaces are unreliable. This report is a relative inspection aid, not a certified metrology record.</p>
</body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

export function downloadText(filename: string, text: string, type: string): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
