import type { GrayImage, RgbImage } from "./types";

export function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(x: number): number {
  const c = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
}

export function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function rgbToGray(img: RgbImage): GrayImage {
  const data = new Float32Array(img.width * img.height);
  for (let i = 0, p = 0; i < data.length; i++, p += 3) {
    data[i] = luminance(img.data[p], img.data[p + 1], img.data[p + 2]);
  }
  return { width: img.width, height: img.height, data };
}

export function cloneGray(img: GrayImage): GrayImage {
  return { width: img.width, height: img.height, data: new Float32Array(img.data) };
}

export function resizeGray(img: GrayImage, width: number, height: number): GrayImage {
  if (img.width === width && img.height === height) return cloneGray(img);
  const data = new Float32Array(width * height);
  const sx = img.width / width;
  const sy = img.height / height;
  for (let y = 0; y < height; y++) {
    const fy = (y + 0.5) * sy - 0.5;
    const y0 = Math.max(0, Math.floor(fy));
    const y1 = Math.min(img.height - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      const x0 = Math.max(0, Math.floor(fx));
      const x1 = Math.min(img.width - 1, x0 + 1);
      const tx = fx - x0;
      const a = img.data[y0 * img.width + x0];
      const b = img.data[y0 * img.width + x1];
      const c = img.data[y1 * img.width + x0];
      const d = img.data[y1 * img.width + x1];
      data[y * width + x] = a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
    }
  }
  return { width, height, data };
}

export function resizeRgb(img: RgbImage, width: number, height: number): RgbImage {
  if (img.width === width && img.height === height) {
    return { width, height, data: new Float32Array(img.data) };
  }
  const channels = [0, 1, 2].map((ch) => {
    const g = new Float32Array(img.width * img.height);
    for (let i = 0; i < g.length; i++) g[i] = img.data[i * 3 + ch];
    return resizeGray({ width: img.width, height: img.height, data: g }, width, height).data;
  });
  const data = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    data[i * 3] = channels[0][i];
    data[i * 3 + 1] = channels[1][i];
    data[i * 3 + 2] = channels[2][i];
  }
  return { width, height, data };
}

export function cropGray(img: GrayImage, x: number, y: number, w: number, h: number): GrayImage {
  const data = new Float32Array(w * h);
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      data[yy * w + xx] = img.data[(y + yy) * img.width + (x + xx)];
    }
  }
  return { width: w, height: h, data };
}

export function cropRgb(img: RgbImage, x: number, y: number, w: number, h: number): RgbImage {
  const data = new Float32Array(w * h * 3);
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const si = ((y + yy) * img.width + (x + xx)) * 3;
      const di = (yy * w + xx) * 3;
      data[di] = img.data[si];
      data[di + 1] = img.data[si + 1];
      data[di + 2] = img.data[si + 2];
    }
  }
  return { width: w, height: h, data };
}

export function shiftGray(img: GrayImage, dx: number, dy: number): GrayImage {
  const { width, height } = img;
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const sy = y - dy;
    const y0 = Math.floor(sy);
    const ty = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = x - dx;
      const x0 = Math.floor(sx);
      const tx = sx - x0;
      data[y * width + x] = sampleGray(img, x0, y0, tx, ty);
    }
  }
  return { width, height, data };
}

/**
 * Rotate and translate so a moving frame lands on the reference.
 * `angleDeg` is the correction angle. Positive rotates the sampled content
 * clockwise in image coordinates (x right, y down) around the image center,
 * then the translation is applied.
 */
export function warpRgb(img: RgbImage, dx: number, dy: number, angleDeg: number): RgbImage {
  if (Math.abs(angleDeg) < 0.02) return shiftRgb(img, dx, dy);
  const { width, height } = img;
  const data = new Float32Array(width * height * 3);
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Inverse map: destination pixel looks up the source location.
      const xr = x - dx - cx;
      const yr = y - dy - cy;
      const sx = c * xr + s * yr + cx;
      const sy = -s * xr + c * yr + cy;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const tx = sx - x0;
      const ty = sy - y0;
      const di = (y * width + x) * 3;
      for (let ch = 0; ch < 3; ch++) data[di + ch] = sampleRgb(img, x0, y0, tx, ty, ch);
    }
  }
  return { width, height, data };
}

export function warpGray(img: GrayImage, dx: number, dy: number, angleDeg: number): GrayImage {
  if (Math.abs(angleDeg) < 0.02) return shiftGray(img, dx, dy);
  const rgb: RgbImage = {
    width: img.width,
    height: img.height,
    data: new Float32Array(img.data.length * 3),
  };
  for (let i = 0; i < img.data.length; i++) {
    rgb.data[i * 3] = img.data[i];
    rgb.data[i * 3 + 1] = img.data[i];
    rgb.data[i * 3 + 2] = img.data[i];
  }
  const warped = warpRgb(rgb, dx, dy, angleDeg);
  const data = new Float32Array(img.data.length);
  for (let i = 0; i < data.length; i++) data[i] = warped.data[i * 3];
  return { width: img.width, height: img.height, data };
}

export function shiftRgb(img: RgbImage, dx: number, dy: number): RgbImage {
  const { width, height } = img;
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const sy = y - dy;
    const y0 = Math.floor(sy);
    const ty = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = x - dx;
      const x0 = Math.floor(sx);
      const tx = sx - x0;
      const di = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) {
        data[di + c] = sampleRgb(img, x0, y0, tx, ty, c);
      }
    }
  }
  return { width, height, data };
}

function sampleGray(img: GrayImage, x0: number, y0: number, tx: number, ty: number): number {
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const a = atGray(img, x0, y0);
  const b = atGray(img, x1, y0);
  const c = atGray(img, x0, y1);
  const d = atGray(img, x1, y1);
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
}

function sampleRgb(img: RgbImage, x0: number, y0: number, tx: number, ty: number, c: number): number {
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const a = atRgb(img, x0, y0, c);
  const b = atRgb(img, x1, y0, c);
  const d = atRgb(img, x0, y1, c);
  const e = atRgb(img, x1, y1, c);
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + d * (1 - tx) * ty + e * tx * ty;
}

function atGray(img: GrayImage, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return 0;
  return img.data[y * img.width + x];
}

function atRgb(img: RgbImage, x: number, y: number, c: number): number {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return 0;
  return img.data[(y * img.width + x) * 3 + c];
}

export function gaussianBlur(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
  if (sigma <= 0.05) return new Float32Array(src);
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = Math.min(width - 1, Math.max(0, x + k));
        acc += src[y * width + xx] * kernel[k + radius];
      }
      tmp[y * width + x] = acc;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = Math.min(height - 1, Math.max(0, y + k));
        acc += tmp[yy * width + x] * kernel[k + radius];
      }
      out[y * width + x] = acc;
    }
  }
  return out;
}

export function laplacianVariance(img: GrayImage): number {
  const { width, height, data } = img;
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = data[i - 1] + data[i + 1] + data[i - width] + data[i + width] - 4 * data[i];
      sum += v;
      sum2 += v * v;
      n++;
    }
  }
  const mean = sum / n;
  return sum2 / n - mean * mean;
}

export function mean(data: Float32Array): number {
  let s = 0;
  for (let i = 0; i < data.length; i++) s += data[i];
  return s / data.length;
}

export function percentile(data: Float32Array, p: number): number {
  const copy = Array.from(data);
  copy.sort((a, b) => a - b);
  const i = Math.min(copy.length - 1, Math.max(0, Math.floor((p / 100) * (copy.length - 1))));
  return copy[i];
}
