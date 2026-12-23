import { Decoder as JpegLosslessDecoder } from 'jpeg-lossless-decoder-js';
import type { CropRect, DecodedFrame, EdgeMask, WindowLevel } from '../../types/dicom';

export const TRANSFER_SYNTAX = {
  IMPLICIT_VR_LE: '1.2.840.10008.1.2',
  EXPLICIT_VR_LE: '1.2.840.10008.1.2.1',
  DEFLATED_EXPLICIT_VR_LE: '1.2.840.10008.1.2.1.99',
  EXPLICIT_VR_BE: '1.2.840.10008.1.2.2',
  JPEG_BASELINE: '1.2.840.10008.1.2.4.50',
  JPEG_EXTENDED: '1.2.840.10008.1.2.4.51',
  JPEG_LOSSLESS: '1.2.840.10008.1.2.4.57',
  JPEG_LOSSLESS_SV1: '1.2.840.10008.1.2.4.70',
  JPEG_LS_LOSSLESS: '1.2.840.10008.1.2.4.80',
  JPEG_LS_LOSSY: '1.2.840.10008.1.2.4.81',
  JPEG2000_LOSSLESS: '1.2.840.10008.1.2.4.90',
  JPEG2000_LOSSY: '1.2.840.10008.1.2.4.91',
  RLE_LOSSLESS: '1.2.840.10008.1.2.5',
} as const;

export interface RawPixelMeta {
  rows: number;
  columns: number;
  bitsAllocated: number;
  bitsStored: number;
  highBit: number;
  pixelRepresentation: number; // 0 = unsigned, 1 = signed
  samplesPerPixel: number;
  planarConfiguration: number; // 0 = interleaved, 1 = planar
  photometricInterpretation: string;
  rescaleSlope: number;
  rescaleIntercept: number;
  transferSyntax: string;
}

export function isEncapsulatedTransferSyntax(ts: string): boolean {
  return (
    ts !== TRANSFER_SYNTAX.IMPLICIT_VR_LE &&
    ts !== TRANSFER_SYNTAX.EXPLICIT_VR_LE &&
    ts !== TRANSFER_SYNTAX.EXPLICIT_VR_BE &&
    ts !== TRANSFER_SYNTAX.DEFLATED_EXPLICIT_VR_LE
  );
}

function computeMinMax(
  data: Int16Array | Uint16Array | Uint8Array | Uint8ClampedArray,
  samplesPerPixel: number
): { minVal: number; maxVal: number } {
  if (samplesPerPixel > 1) {
    return { minVal: 0, maxVal: 255 };
  }
  let minVal = Infinity;
  let maxVal = -Infinity;
  const step = data.length > 262144 ? 2 : 1;
  for (let i = 0; i < data.length; i += step) {
    const v = data[i];
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    return { minVal: 0, maxVal: 255 };
  }
  return { minVal, maxVal };
}

/** Decode DICOM PackBits RLE (1.2.840.10008.1.2.5) */
function decodeRleFrame(compressed: Uint8Array, meta: RawPixelMeta): Uint8Array | Uint16Array | Int16Array {
  const view = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
  const numSegments = view.getUint32(0, true);
  const offsets: number[] = [];
  for (let i = 0; i < numSegments; i++) {
    offsets.push(view.getUint32((i + 1) * 4, true));
  }

  const pixelCount = meta.rows * meta.columns;
  const segments: Uint8Array[] = [];

  for (let s = 0; s < numSegments; s++) {
    const start = offsets[s];
    const end = s + 1 < numSegments ? offsets[s + 1] : compressed.byteLength;
    const out = new Uint8Array(pixelCount);
    let inIdx = start;
    let outIdx = 0;

    while (inIdx < end && outIdx < pixelCount) {
      const header = compressed[inIdx++];
      if (header <= 127) {
        const count = header + 1;
        for (let k = 0; k < count && inIdx < end && outIdx < pixelCount; k++) {
          out[outIdx++] = compressed[inIdx++];
        }
      } else if (header !== 128) {
        const count = 257 - header;
        const val = compressed[inIdx++];
        for (let k = 0; k < count && outIdx < pixelCount; k++) {
          out[outIdx++] = val;
        }
      }
    }
    segments.push(out);
  }

  if (meta.bitsAllocated === 16 && meta.samplesPerPixel === 1 && segments.length >= 2) {
    // Segment 0 = MSB, Segment 1 = LSB
    const msb = segments[0];
    const lsb = segments[1];
    if (meta.pixelRepresentation === 1) {
      const result = new Int16Array(pixelCount);
      for (let i = 0; i < pixelCount; i++) {
        const raw = (msb[i] << 8) | lsb[i];
        result[i] = raw >= 0x8000 ? raw - 0x10000 : raw;
      }
      return result;
    }
    const result = new Uint16Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      result[i] = (msb[i] << 8) | lsb[i];
    }
    return result;
  }

  if (meta.samplesPerPixel === 3 && segments.length >= 3) {
    const result = new Uint8Array(pixelCount * 3);
    for (let i = 0; i < pixelCount; i++) {
      result[i * 3] = segments[0][i];
      result[i * 3 + 1] = segments[1][i];
      result[i * 3 + 2] = segments[2][i];
    }
    return result;
  }

  return segments[0] ?? new Uint8Array(pixelCount);
}

/** Decode standard 8-bit JPEG Baseline / Extended via browser native ImageBitmap */
async function decodeBrowserJpeg(compressed: Uint8Array, meta: RawPixelMeta): Promise<DecodedFrame> {
  // Ensure clean standalone ArrayBuffer slice for Blob
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const blob = new Blob([copy], { type: 'image/jpeg' });
  const bitmap = await createImageBitmap(blob);

  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bitmap.close();
    throw new Error('无法创建 2D Canvas 上下文解码 JPEG 帧');
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);

  if (meta.samplesPerPixel === 1) {
    // Extract single luminance channel so W/L dragging works smoothly on JPEG-compressed DSA/XA!
    const count = canvas.width * canvas.height;
    const gray = new Uint8Array(count);
    const src = imgData.data;
    let minVal = 255;
    let maxVal = 0;
    for (let i = 0; i < count; i++) {
      const v = src[i * 4];
      gray[i] = v;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
    return {
      width: canvas.width,
      height: canvas.height,
      samplesPerPixel: 1,
      photometricInterpretation: meta.photometricInterpretation,
      pixelData: gray,
      rescaleSlope: meta.rescaleSlope,
      rescaleIntercept: meta.rescaleIntercept,
      minVal,
      maxVal,
    };
  }

  return {
    width: canvas.width,
    height: canvas.height,
    samplesPerPixel: 4,
    photometricInterpretation: 'RGB',
    pixelData: imgData.data,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    minVal: 0,
    maxVal: 255,
    isRgba: true,
  };
}

/** Normalize 16-bit raw array with BitsStored masking / sign extension */
function normalize16BitPixels(
  raw: Uint16Array,
  bitsStored: number,
  pixelRepresentation: number
): Uint16Array | Int16Array {
  if (pixelRepresentation === 1) {
    const signed = new Int16Array(raw.length);
    if (bitsStored < 16) {
      const signBit = 1 << (bitsStored - 1);
      const mask = (1 << bitsStored) - 1;
      const extend = ~mask;
      for (let i = 0; i < raw.length; i++) {
        const val = raw[i] & mask;
        signed[i] = val & signBit ? val | extend : val;
      }
    } else {
      for (let i = 0; i < raw.length; i++) {
        const val = raw[i];
        signed[i] = val >= 0x8000 ? val - 0x10000 : val;
      }
    }
    return signed;
  }

  if (bitsStored < 16) {
    const mask = (1 << bitsStored) - 1;
    const out = new Uint16Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      out[i] = raw[i] & mask;
    }
    return out;
  }

  return raw;
}

/** Decode any single DICOM frame buffer into normalized DecodedFrame */
export async function decodeDicomFrame(rawBytes: Uint8Array, meta: RawPixelMeta): Promise<DecodedFrame> {
  const ts = meta.transferSyntax;

  // 1. JPEG Lossless (most common in Siemens/Philips/GE cath lab DSA!)
  if (ts === TRANSFER_SYNTAX.JPEG_LOSSLESS || ts === TRANSFER_SYNTAX.JPEG_LOSSLESS_SV1) {
    const decoder = new JpegLosslessDecoder();
    const bytesPerComponent = meta.bitsAllocated > 8 ? 2 : 1;
    const decodedBuf = decoder.decode(
      rawBytes.buffer as ArrayBuffer,
      rawBytes.byteOffset,
      rawBytes.byteLength,
      bytesPerComponent
    );

    let pixelData: Int16Array | Uint16Array | Uint8Array;
    if (bytesPerComponent === 2) {
      const u16 = new Uint16Array(decodedBuf);
      pixelData = normalize16BitPixels(u16, meta.bitsStored, meta.pixelRepresentation);
    } else {
      pixelData = new Uint8Array(decodedBuf);
    }
    const { minVal, maxVal } = computeMinMax(pixelData, meta.samplesPerPixel);
    return {
      width: meta.columns,
      height: meta.rows,
      samplesPerPixel: meta.samplesPerPixel,
      photometricInterpretation: meta.photometricInterpretation,
      pixelData,
      rescaleSlope: meta.rescaleSlope,
      rescaleIntercept: meta.rescaleIntercept,
      minVal,
      maxVal,
    };
  }

  // 2. JPEG Baseline / Extended
  if (ts === TRANSFER_SYNTAX.JPEG_BASELINE || ts === TRANSFER_SYNTAX.JPEG_EXTENDED) {
    return decodeBrowserJpeg(rawBytes, meta);
  }

  // 3. RLE Lossless
  if (ts === TRANSFER_SYNTAX.RLE_LOSSLESS) {
    const pixelData = decodeRleFrame(rawBytes, meta);
    const { minVal, maxVal } = computeMinMax(pixelData, meta.samplesPerPixel);
    return {
      width: meta.columns,
      height: meta.rows,
      samplesPerPixel: meta.samplesPerPixel,
      photometricInterpretation: meta.photometricInterpretation,
      pixelData,
      rescaleSlope: meta.rescaleSlope,
      rescaleIntercept: meta.rescaleIntercept,
      minVal,
      maxVal,
    };
  }

  // 4. Unsupported compressed syntaxes (give actionable clinical message)
  if (isEncapsulatedTransferSyntax(ts)) {
    throw new Error(
      `暂不支持该 DICOM 压缩传输语法 (${ts})。当前支持未压缩、JPEG Baseline、JPEG Lossless 与 RLE。`
    );
  }

  // 5. Uncompressed Pixel Data (Little Endian or Big Endian)
  const pixelCount = meta.rows * meta.columns * meta.samplesPerPixel;
  let pixelData: Int16Array | Uint16Array | Uint8Array;

  if (meta.bitsAllocated === 16) {
    const isBigEndian = ts === TRANSFER_SYNTAX.EXPLICIT_VR_BE;
    const u16 = new Uint16Array(pixelCount);
    const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    const maxLen = Math.min(pixelCount, Math.floor(rawBytes.byteLength / 2));
    for (let i = 0; i < maxLen; i++) {
      u16[i] = view.getUint16(i * 2, !isBigEndian);
    }
    pixelData = normalize16BitPixels(u16, meta.bitsStored, meta.pixelRepresentation);
  } else {
    pixelData = new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, Math.min(pixelCount, rawBytes.byteLength));
  }

  // Convert planar RGB to interleaved RGB if needed
  if (meta.samplesPerPixel === 3 && meta.planarConfiguration === 1 && pixelData instanceof Uint8Array) {
    const planeSize = meta.rows * meta.columns;
    const interleaved = new Uint8Array(planeSize * 3);
    for (let i = 0; i < planeSize; i++) {
      interleaved[i * 3] = pixelData[i];
      interleaved[i * 3 + 1] = pixelData[planeSize + i];
      interleaved[i * 3 + 2] = pixelData[planeSize * 2 + i];
    }
    pixelData = interleaved;
  }

  const { minVal, maxVal } = computeMinMax(pixelData, meta.samplesPerPixel);
  return {
    width: meta.columns,
    height: meta.rows,
    samplesPerPixel: meta.samplesPerPixel,
    photometricInterpretation: meta.photometricInterpretation,
    pixelData,
    rescaleSlope: meta.rescaleSlope,
    rescaleIntercept: meta.rescaleIntercept,
    minVal,
    maxVal,
  };
}

/** Convert a DecodedFrame into an ImageData using Window/Level, Rescale, Invert, and Color Space */
export function frameToImageData(frame: DecodedFrame, wl: WindowLevel): ImageData {
  const { width, height, pixelData, samplesPerPixel, photometricInterpretation, rescaleSlope, rescaleIntercept } =
    frame;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const pixelCount = width * height;

  if (frame.isRgba && pixelData instanceof Uint8ClampedArray) {
    // Allow subtle brightness/contrast adjustment on RGB frames when W/L differs from 255/128
    const contrast = 255 / Math.max(1, wl.width);
    const offset = 128 - wl.center * contrast;
    const isDefault = Math.abs(wl.width - 255) < 0.5 && Math.abs(wl.center - 128) < 0.5 && !wl.invert;
    if (isDefault) {
      rgba.set(pixelData);
    } else {
      for (let i = 0; i < rgba.length; i += 4) {
        let r = pixelData[i] * contrast + offset;
        let g = pixelData[i + 1] * contrast + offset;
        let b = pixelData[i + 2] * contrast + offset;
        if (wl.invert) {
          r = 255 - r;
          g = 255 - g;
          b = 255 - b;
        }
        rgba[i] = r;
        rgba[i + 1] = g;
        rgba[i + 2] = b;
        rgba[i + 3] = 255;
      }
    }
    return new ImageData(rgba, width, height);
  }

  if (samplesPerPixel === 3) {
    const isYbr = photometricInterpretation.startsWith('YBR');
    const contrast = 255 / Math.max(1, wl.width);
    const offset = 128 - wl.center * contrast;
    for (let i = 0; i < pixelCount; i++) {
      let c0 = pixelData[i * 3];
      let c1 = pixelData[i * 3 + 1];
      let c2 = pixelData[i * 3 + 2];
      let r: number;
      let g: number;
      let b: number;
      if (isYbr) {
        r = c0 + 1.402 * (c2 - 128);
        g = c0 - 0.344136 * (c1 - 128) - 0.714136 * (c2 - 128);
        b = c0 + 1.772 * (c1 - 128);
      } else {
        r = c0;
        g = c1;
        b = c2;
      }
      r = r * contrast + offset;
      g = g * contrast + offset;
      b = b * contrast + offset;
      if (wl.invert) {
        r = 255 - r;
        g = 255 - g;
        b = 255 - b;
      }
      const o = i * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
    return new ImageData(rgba, width, height);
  }

  // Monochrome 1 / 2 with standard DICOM linear VOI LUT
  const isMono1 = photometricInterpretation === 'MONOCHROME1';
  const invert = isMono1 ? !wl.invert : wl.invert;
  const ww = Math.max(1, wl.width);
  const wc = wl.center;
  const low = wc - 0.5 - (ww - 1) / 2;
  const high = wc - 0.5 + (ww - 1) / 2;
  const invSpan = 255 / Math.max(1, high - low);

  for (let i = 0; i < pixelCount; i++) {
    const hu = pixelData[i] * rescaleSlope + rescaleIntercept;
    let gray: number;
    if (hu <= low) {
      gray = 0;
    } else if (hu >= high) {
      gray = 255;
    } else {
      gray = (hu - low) * invSpan;
    }
    if (invert) gray = 255 - gray;
    const v = gray < 0 ? 0 : gray > 255 ? 255 : gray | 0;
    const o = i * 4;
    rgba[o] = v;
    rgba[o + 1] = v;
    rgba[o + 2] = v;
    rgba[o + 3] = 255;
  }

  return new ImageData(rgba, width, height);
}

export interface ComposeOptions {
  wl: WindowLevel;
  crop: CropRect | null;
  edgeMask: EdgeMask;
  angleLabel?: string;
  frameCounterLabel?: string;
  /** Render overlays in pure neutral grayscale so 256-gray lossless GIF stays 100% monochrome */
  monochromeOverlay?: boolean;
  /** Force even output dimensions for H.264 compatibility */
  ensureEvenDimensions?: boolean;
  /** Optional max width scaling (used for GIF size control) */
  maxWidth?: number;
}

/**
 * Render a DecodedFrame into a target Canvas applying W/L, privacy edge mask, crop,
 * and optional de-identified C-arm angle badge.
 */
export function composeFrameToCanvas(
  frame: DecodedFrame,
  targetCanvas: HTMLCanvasElement,
  options: ComposeOptions
): { width: number; height: number } {
  // 1. Render full base frame to temporary canvas
  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = frame.width;
  baseCanvas.height = frame.height;
  const baseCtx = baseCanvas.getContext('2d');
  if (!baseCtx) throw new Error('Canvas 2D 上下文不可用');

  const imgData = frameToImageData(frame, options.wl);
  baseCtx.putImageData(imgData, 0, 0);

  // 2. Apply privacy edge black bars directly over source pixels
  const { edgeMask } = options;
  baseCtx.fillStyle = '#000000';
  if (edgeMask.top > 0) {
    baseCtx.fillRect(0, 0, frame.width, Math.round(frame.height * edgeMask.top));
  }
  if (edgeMask.bottom > 0) {
    const h = Math.round(frame.height * edgeMask.bottom);
    baseCtx.fillRect(0, frame.height - h, frame.width, h);
  }
  if (edgeMask.left > 0) {
    baseCtx.fillRect(0, 0, Math.round(frame.width * edgeMask.left), frame.height);
  }
  if (edgeMask.right > 0) {
    const w = Math.round(frame.width * edgeMask.right);
    baseCtx.fillRect(frame.width - w, 0, w, frame.height);
  }

  // 3. Determine crop region
  const crop = options.crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const sx = Math.max(0, Math.round(crop.x * frame.width));
  const sy = Math.max(0, Math.round(crop.y * frame.height));
  const sw = Math.max(16, Math.min(frame.width - sx, Math.round(crop.width * frame.width)));
  const sh = Math.max(16, Math.min(frame.height - sy, Math.round(crop.height * frame.height)));

  // 4. Determine output dimensions (scaling + H.264 even-size alignment)
  let outW = sw;
  let outH = sh;
  if (options.maxWidth && options.maxWidth > 0 && outW > options.maxWidth) {
    const scale = options.maxWidth / outW;
    outW = Math.round(outW * scale);
    outH = Math.round(outH * scale);
  }
  if (options.ensureEvenDimensions) {
    outW = Math.max(16, outW - (outW % 2));
    outH = Math.max(16, outH - (outH % 2));
  }

  if (targetCanvas.width !== outW) targetCanvas.width = outW;
  if (targetCanvas.height !== outH) targetCanvas.height = outH;

  const ctx = targetCanvas.getContext('2d');
  if (!ctx) throw new Error('目标 Canvas 上下文不可用');
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, outW, outH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(baseCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

  // 5. Optional de-identified C-arm angle badge (zero patient PHI)
  if (options.angleLabel) {
    const fontSize = Math.max(11, Math.min(18, Math.round(outW * 0.026)));
    ctx.font = `600 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace`;
    const padX = Math.round(fontSize * 0.6);
    const padY = Math.round(fontSize * 0.35);
    const margin = Math.round(fontSize * 0.75);
    const metrics = ctx.measureText(options.angleLabel);
    const boxW = Math.ceil(metrics.width + padX * 2);
    const boxH = Math.ceil(fontSize + padY * 2);

    ctx.fillStyle = options.monochromeOverlay ? 'rgba(10, 10, 10, 0.78)' : 'rgba(8, 11, 16, 0.72)';
    ctx.beginPath();
    ctx.roundRect(margin, outH - margin - boxH, boxW, boxH, 5);
    ctx.fill();

    ctx.strokeStyle = options.monochromeOverlay ? 'rgba(215, 215, 215, 0.45)' : 'rgba(56, 189, 248, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = options.monochromeOverlay ? '#F0F0F0' : '#E2E8F0';
    ctx.textBaseline = 'middle';
    ctx.fillText(options.angleLabel, margin + padX, outH - margin - boxH / 2 + 0.5);
  }

  // 6. Optional frame counter badge
  if (options.frameCounterLabel) {
    const fontSize = Math.max(10, Math.min(15, Math.round(outW * 0.022)));
    ctx.font = `500 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace`;
    const padX = Math.round(fontSize * 0.55);
    const padY = Math.round(fontSize * 0.3);
    const margin = Math.round(fontSize * 0.75);
    const metrics = ctx.measureText(options.frameCounterLabel);
    const boxW = Math.ceil(metrics.width + padX * 2);
    const boxH = Math.ceil(fontSize + padY * 2);

    ctx.fillStyle = options.monochromeOverlay ? 'rgba(10, 10, 10, 0.74)' : 'rgba(8, 11, 16, 0.68)';
    ctx.beginPath();
    ctx.roundRect(outW - margin - boxW, outH - margin - boxH, boxW, boxH, 5);
    ctx.fill();

    ctx.fillStyle = options.monochromeOverlay ? '#C8C8C8' : '#94A3B8';
    ctx.textBaseline = 'middle';
    ctx.fillText(options.frameCounterLabel, outW - margin - boxW + padX, outH - margin - boxH / 2 + 0.5);
  }

  return { width: outW, height: outH };
}
