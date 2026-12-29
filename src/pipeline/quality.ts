import { laplacianVariance } from "./image";
import { lightDiversityDeg } from "./lights";
import type { CaptureWarning, GrayImage, LightEstimate } from "./types";

export function assessCapture(
  images: GrayImage[],
  lights: LightEstimate[],
  alignment: { index: number; dx: number; dy: number; angleDeg?: number; score: number }[],
  specularFraction: number,
): CaptureWarning[] {
  const warnings: CaptureWarning[] = [];
  if (images.length < 4) {
    warnings.push({
      code: "few-lights",
      level: "bad",
      message: "Photometric stereo needs at least four light directions. Three can solve a normal, but shadows and glare leave too little redundancy.",
    });
  } else if (images.length < 6) {
    warnings.push({
      code: "few-lights",
      level: "warn",
      message: "Six or more light directions give a more stable normal when some readings are in shadow or glare.",
    });
  }

  const diversity = lightDiversityDeg(lights);
  if (diversity < 12) {
    warnings.push({
      code: "light-diversity",
      level: "bad",
      message: "Light directions are too similar. Move the lamp farther around the part between shots.",
    });
  }

  for (let i = 0; i < images.length; i++) {
    const blur = laplacianVariance(images[i]);
    const brightness = brightLevel(images[i].data);
    if (blur < 0.00002 && brightness > 0.08) {
      warnings.push({
        code: "blur",
        level: "warn",
        message: `Frame ${i + 1} looks soft. Brace the camera and use a short exposure.`,
      });
    }
    if (brightness < 0.06) {
      warnings.push({
        code: "dark",
        level: "warn",
        message: `Frame ${i + 1} is underexposed. Raise the lamp output or exposure, without clipping the highlights.`,
      });
    }
    let sat = 0;
    for (let p = 0; p < images[i].data.length; p++) if (images[i].data[p] > 0.98) sat++;
    if (sat / images[i].data.length > 0.04) {
      warnings.push({
        code: "clip",
        level: "warn",
        message: `Frame ${i + 1} has clipped highlights. Glossy spots will be treated as missing data.`,
      });
    }
  }

  for (const a of alignment) {
    const mag = Math.hypot(a.dx, a.dy);
    const angle = Math.abs(a.angleDeg ?? 0);
    if (mag > 8 || angle > 3) {
      warnings.push({
        code: "motion",
        level: "bad",
        message: `Frame ${a.index + 1} moved by ${mag.toFixed(1)} px and ${angle.toFixed(1)} deg. Alignment corrected rotation and translation, but a large move still hurts the normals.`,
      });
    } else if (mag > 1.5 || angle > 0.4) {
      warnings.push({
        code: "motion",
        level: "info",
        message: `Frame ${a.index + 1} was aligned by ${mag.toFixed(1)} px and ${angle.toFixed(1)} deg.`,
      });
    }
  }

  if (specularFraction > 0.02) {
    warnings.push({
      code: "gloss",
      level: "warn",
      message: "A large share of readings look specular. Photometric stereo assumes a mostly matte surface. Polished metal, glass, and mirror finishes are unreliable with this method.",
    });
  } else if (specularFraction > 0.012) {
    warnings.push({
      code: "gloss",
      level: "info",
      message: "Some glare was rejected. Matte or lightly satin surfaces reconstruct more reliably than glossy ones.",
    });
  }

  if (lights.some((l) => l.source === "uncalibrated")) {
    warnings.push({
      code: "uncalibrated-lights",
      level: "warn",
      message: "Light directions were estimated from the photos alone. Depth stays relative, and a sphere or known clock positions will be more trustworthy.",
    });
  }

  return warnings;
}

/** Bright level of the lit subject. A black surround must not count as underexposure. */
function brightLevel(data: Float32Array): number {
  const sample: number[] = [];
  const step = Math.max(1, Math.floor(data.length / 3000));
  for (let i = 0; i < data.length; i += step) sample.push(data[i]);
  sample.sort((a, b) => a - b);
  // A small part on a dark bench leaves most pixels dark. The 98th percentile
  // tracks the lit subject instead of the surround.
  return sample[Math.floor(sample.length * 0.98)] ?? 0;
}
