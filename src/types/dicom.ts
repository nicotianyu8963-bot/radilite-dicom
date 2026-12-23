export type ModalityGroup = 'DSA' | 'CTA' | 'OTHER';

export interface CarmAngle {
  primary: number | null;   // + = LAO, - = RAO
  secondary: number | null; // + = CRA, - = CAU
  label: string;            // e.g. "LAO 26° / CAU 12°"
  fileSafe: string;         // e.g. "LAO26_CAU12"
}

export interface WindowLevel {
  width: number;
  center: number;
  invert: boolean;
}

/** Normalized [0..1] crop rectangle relative to original image dimensions */
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Normalized [0..0.35] black bar privacy mask along each edge */
export interface EdgeMask {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface DecodedFrame {
  width: number;
  height: number;
  samplesPerPixel: number;
  photometricInterpretation: string;
  pixelData: Int16Array | Uint16Array | Uint8Array | Uint8ClampedArray;
  rescaleSlope: number;
  rescaleIntercept: number;
  minVal: number;
  maxVal: number;
  /** True when pixelData is already packed RGBA (e.g. decoded via browser ImageBitmap) */
  isRgba?: boolean;
}

export interface DicomFrameSource {
  id: string;
  frameIndex: number;
  instanceNumber: number;
  sliceLocation: number | null;
  imagePositionZ: number | null;
  decode: () => Promise<DecodedFrame>;
}

export interface DicomSeries {
  id: string;
  seriesNumber: number;
  seriesDescription: string;
  modality: string;
  group: ModalityGroup;
  isMultiFrame: boolean;
  frameCount: number;
  nativeFps: number;
  rows: number;
  columns: number;
  angle: CarmAngle;
  acquisitionTime: string;
  studyDate: string;
  studyDescription: string;
  // Patient metadata (strictly for optional on-screen overlay; NEVER exported)
  patientName: string;
  patientId: string;
  patientSex: string;
  patientAge: string;
  institutionName: string;
  sliceThickness: number | null;
  kvp: number | null;
  transferSyntax: string;
  defaultWL: WindowLevel;
  frames: DicomFrameSource[];
  thumbnailUrl?: string;
  isDemo?: boolean;
}

export interface SeriesViewState {
  currentFrame: number;
  inFrame: number;
  outFrame: number;
  wl: WindowLevel;
  crop: CropRect | null;
  edgeMask: EdgeMask;
}

export type ExportFormat = 'mp4' | 'gif' | 'png' | 'jpg' | 'zip-png' | 'zip-jpg';

export interface ExportOptions {
  format: ExportFormat;
  speedMultiplier: number;
  useCustomFps: boolean;
  customFps: number;
  burnAngleOverlay: boolean;
  burnFrameCounter: boolean;
  mp4Quality: 'standard' | 'high' | 'presentation';
  gifMaxWidth: number; // 0 = original
  gifQuality: 'compact' | 'balanced' | 'high';
  jpgQuality: number;
}

export interface ExportProgress {
  active: boolean;
  label: string;
  current: number;
  total: number;
  detail?: string;
}

export interface ImportSummary {
  totalFilesScanned: number;
  dicomFilesParsed: number;
  skippedFiles: number;
  seriesCount: number;
  warnings: string[];
}
