export type Vec3 = [number, number, number];

export interface GrayImage {
  width: number;
  height: number;
  data: Float32Array;
}

export interface RgbImage {
  width: number;
  height: number;
  /** Linear RGB, interleaved, 0..1 */
  data: Float32Array;
}

export interface LightEstimate {
  direction: Vec3;
  intensity: number;
  source: "clock" | "matte-sphere" | "shiny-sphere" | "uncalibrated" | "near-lamp";
}

export type DefectKind = "scratch" | "pit" | "dent" | "texture";

export interface Defect {
  id: string;
  kind: DefectKind;
  cx: number;
  cy: number;
  areaPx: number;
  lengthPx: number;
  widthPx: number;
  depthRel: number;
  lengthMm: number | null;
  widthMm: number | null;
  depthMm: number | null;
  angleDeg: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  grade: "pass" | "fail" | "review";
  reasons: string[];
}

export interface Tolerances {
  maxScratchLengthMm: number;
  maxScratchWidthMm: number;
  maxPitDiameterMm: number;
  maxDentDepthMm: number;
  maxDentDiameterMm: number;
  maxDefectCount: number;
  /** Used only when scale is unknown: limits in pixels / relative depth. */
  maxScratchLengthPx: number;
  maxPitDiameterPx: number;
  maxDentDepthRel: number;
}

export interface ScaleCalibration {
  mmPerPixel: number;
  label: string;
}

export interface CaptureWarning {
  code: string;
  level: "info" | "warn" | "bad";
  message: string;
}

export interface Roughness {
  sa: number;
  sq: number;
  unit: "relative" | "mm";
}

export interface InspectionMaps {
  width: number;
  height: number;
  albedo: Float32Array;
  nx: Float32Array;
  ny: Float32Array;
  nz: Float32Array;
  heightMap: Float32Array;
  curvature: Float32Array;
  residual: Float32Array;
  confidence: Float32Array;
  preview: Float32Array;
}

export interface InspectionResult {
  maps: InspectionMaps;
  lights: LightEstimate[];
  defects: Defect[];
  warnings: CaptureWarning[];
  roughness: Roughness;
  grade: "pass" | "fail" | "review";
  alignment: { index: number; dx: number; dy: number; angleDeg: number; score: number }[];
  flipRelief: boolean;
  notes: string[];
  /** Mean absolute error when each light is predicted from the other lights' reconstruction. */
  holdoutMae: number;
  holdoutMap: Float32Array;
  lightMode: "clock" | "sphere" | "uncalibrated" | "provided" | "near-lamp";
}

export const DEFAULT_TOLERANCES: Tolerances = {
  maxScratchLengthMm: 8,
  maxScratchWidthMm: 0.4,
  maxPitDiameterMm: 1.2,
  maxDentDepthMm: 0.15,
  maxDentDiameterMm: 6,
  maxDefectCount: 12,
  maxScratchLengthPx: 48,
  maxPitDiameterPx: 14,
  maxDentDepthRel: 1.6,
};
