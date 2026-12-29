import { srgbToLinear } from "../pipeline/image";
import type { RgbImage } from "../pipeline/types";

export async function decodeToLinear(source: Blob | string): Promise<RgbImage> {
  const blob = typeof source === "string" ? await fetch(source).then((r) => {
    if (!r.ok) throw new Error(`Could not load ${source}`);
    return r.blob();
  }) : source;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is unavailable.");
  ctx.drawImage(bitmap, 0, 0);
  const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
  const data = new Float32Array(bitmap.width * bitmap.height * 3);
  for (let i = 0, p = 0; i < bitmap.width * bitmap.height; i++, p += 4) {
    data[i * 3] = srgbToLinear(pixels[p]);
    data[i * 3 + 1] = srgbToLinear(pixels[p + 1]);
    data[i * 3 + 2] = srgbToLinear(pixels[p + 2]);
  }
  bitmap.close();
  return { width: canvas.width, height: canvas.height, data };
}

export function linearPreviewUrl(img: RgbImage): string {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const out = ctx.createImageData(img.width, img.height);
  for (let i = 0; i < img.width * img.height; i++) {
    out.data[i * 4] = Math.round(Math.min(1, img.data[i * 3]) * 255);
    out.data[i * 4 + 1] = Math.round(Math.min(1, img.data[i * 3 + 1]) * 255);
    out.data[i * 4 + 2] = Math.round(Math.min(1, img.data[i * 3 + 2]) * 255);
    out.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return canvas.toDataURL("image/png");
}
