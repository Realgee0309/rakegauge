import type { InspectionResult, ScaleCalibration, Tolerances } from "../pipeline/types";

/** Minimal PDF with one JPEG map and plain text. No external library. */
export function buildReportPdf(args: {
  partName: string;
  result: InspectionResult;
  tolerances: Tolerances;
  scale: ScaleCalibration | null;
  jpeg: Uint8Array;
  imageWidth: number;
  imageHeight: number;
}): Blob {
  const lines = [
    "RakeGauge inspection report",
    args.partName,
    `Grade ${args.result.grade}`,
    `Shape defects ${args.result.defects.filter((d) => d.kind !== "texture").length}`,
    `Hold-out residual ${args.result.holdoutMae.toFixed(3)}`,
    args.scale
      ? `Scale ${args.scale.mmPerPixel.toFixed(4)} mm/px`
      : "Depth is relative. No scale calibration was applied.",
    `Roughness Sa ${args.result.roughness.sa.toFixed(3)} ${args.result.roughness.unit}`,
    "",
    "Defects",
    ...args.result.defects.slice(0, 18).map((d) => {
      const length = d.lengthMm != null ? `${d.lengthMm.toFixed(2)} mm` : `${d.lengthPx.toFixed(1)} px`;
      const depth = d.depthMm != null ? `${d.depthMm.toFixed(3)} mm` : d.depthRel.toFixed(2);
      return `${d.id}  ${d.kind}  ${length}  depth ${depth}  ${d.grade}`;
    }),
    "",
    "Capture notes",
    ...args.result.warnings.slice(0, 8).map((w) => w.message),
    "",
    "Photometric stereo is a relative inspection aid, not certified metrology.",
    "Glossy and mirror surfaces are unreliable.",
  ];

  const encoder = new TextEncoder();
  const content = textStream(lines);
  const image = args.jpeg;
  const objects: Uint8Array[] = [];
  const offsets: number[] = [0];

  const add = (body: Uint8Array | string) => {
    objects.push(typeof body === "string" ? encoder.encode(body) : body);
  };

  add("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  add("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  add("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> >>\nendobj\n");
  add(`4 0 obj\n<< /Length ${content.length} >>\nstream\n`);
  objects[objects.length - 1] = concat(objects[objects.length - 1], content, encoder.encode("\nendstream\nendobj\n"));
  add("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n");
  const imgHeader = encoder.encode(
    `6 0 obj\n<< /Type /XObject /Subtype /Image /Width ${args.imageWidth} /Height ${args.imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`,
  );
  add(concat(imgHeader, image, encoder.encode("\nendstream\nendobj\n")));

  const header = encoder.encode("%PDF-1.4\n");
  const chunks: Uint8Array[] = [header];
  let offset = header.length;
  for (const obj of objects) {
    offsets.push(offset);
    chunks.push(obj);
    offset += obj.length;
  }
  const xrefStart = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(encoder.encode(xref));
  return new Blob(chunks as BlobPart[], { type: "application/pdf" });
}

function textStream(lines: string[]): Uint8Array {
  const escaped = lines.map((line) => line.replace(/[\\()]/g, (ch) => `\\${ch}`).slice(0, 92));
  let y = 470;
  const ops = ["q", "220 0 0 180 36 560 cm", "/Im1 Do", "Q", "BT", "/F1 10 Tf", "36 740 Td"];
  // Title block sits above the image; defect lines sit below it.
  const head = escaped.slice(0, 6);
  const tail = escaped.slice(6);
  const parts = ["BT", "/F1 11 Tf", "36 760 Td"];
  head.forEach((line, i) => {
    if (i) parts.push("0 -14 Td");
    parts.push(`(${line}) Tj`);
  });
  parts.push("ET", "BT", "/F1 9 Tf", `36 ${y} Td`);
  tail.forEach((line, i) => {
    if (i) parts.push("0 -12 Td");
    parts.push(`(${line}) Tj`);
  });
  parts.push("ET");
  void ops;
  return new TextEncoder().encode(parts.join("\n"));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function canvasJpeg(canvas: HTMLCanvasElement): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
  if (!blob) throw new Error("Could not encode the map.");
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
}
