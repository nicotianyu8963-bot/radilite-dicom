import { applyPalette, GIFEncoder, quantize } from 'gifenc';
import JSZip from 'jszip';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { frameCache } from '../dicom/cache';
import { composeFrameToCanvas } from '../dicom/decoders';
import type { DicomSeries, ExportOptions, SeriesViewState } from '../../types/dicom';

export type ProgressCallback = (current: number, total: number, detail?: string) => void;

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function buildExportBaseName(series: DicomSeries, inFrame: number, outFrame: number, singleFrame?: number): string {
  const seq = `S${String(series.seriesNumber).padStart(2, '0')}`;
  const mod = series.group;
  const anglePart = series.angle.fileSafe ? `_${series.angle.fileSafe}` : '';
  const framePart =
    singleFrame !== undefined
      ? `_F${String(singleFrame + 1).padStart(3, '0')}`
      : `_F${inFrame + 1}-${outFrame + 1}`;
  return `${seq}_${mod}${anglePart}${framePart}`;
}

export function resolveExportFps(series: DicomSeries, options: ExportOptions): number {
  const raw = options.useCustomFps ? options.customFps : series.nativeFps * options.speedMultiplier;
  return Math.max(1, Math.min(60, Math.round(raw * 10) / 10));
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderSeriesFrame(
  series: DicomSeries,
  frameIndex: number,
  state: SeriesViewState,
  options: ExportOptions,
  canvas: HTMLCanvasElement,
  extras: { ensureEvenDimensions?: boolean; maxWidth?: number; exportStep?: number; exportTotal?: number }
): Promise<{ width: number; height: number }> {
  const src = series.frames[frameIndex];
  const decoded = await frameCache.getOrDecode(src.id, src.decode);
  const angleLabel = options.burnAngleOverlay && series.angle.label ? series.angle.label : undefined;
  const frameCounterLabel =
    options.burnFrameCounter && extras.exportStep !== undefined && extras.exportTotal !== undefined
      ? `${extras.exportStep}/${extras.exportTotal}`
      : undefined;

  return composeFrameToCanvas(decoded, canvas, {
    wl: state.wl,
    crop: state.crop,
    edgeMask: state.edgeMask,
    angleLabel,
    frameCounterLabel,
    ensureEvenDimensions: extras.ensureEvenDimensions,
    maxWidth: extras.maxWidth,
  });
}

/** Export a single de-identified frame as PNG or JPG */
export async function exportSingleImage(
  series: DicomSeries,
  state: SeriesViewState,
  options: ExportOptions,
  format: 'png' | 'jpg'
): Promise<string> {
  const canvas = document.createElement('canvas');
  await renderSeriesFrame(series, state.currentFrame, state, options, canvas, {
    exportStep: state.currentFrame + 1,
    exportTotal: series.frameCount,
  });

  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('无法生成图片 Blob'))),
      mime,
      format === 'jpg' ? options.jpgQuality : undefined
    );
  });

  const filename = `${buildExportBaseName(series, state.inFrame, state.outFrame, state.currentFrame)}.${format}`;
  triggerBlobDownload(blob, filename);
  return filename;
}

/** Export trimmed sequence frames as a ZIP archive of PNG or JPG images */
export async function exportFramesZip(
  series: DicomSeries,
  state: SeriesViewState,
  options: ExportOptions,
  imageFormat: 'png' | 'jpg',
  onProgress?: ProgressCallback
): Promise<string> {
  const zip = new JSZip();
  const canvas = document.createElement('canvas');
  const total = state.outFrame - state.inFrame + 1;
  const mime = imageFormat === 'png' ? 'image/png' : 'image/jpeg';
  const baseName = buildExportBaseName(series, state.inFrame, state.outFrame);

  for (let i = 0; i < total; i++) {
    const fIdx = state.inFrame + i;
    await renderSeriesFrame(series, fIdx, state, options, canvas, {
      exportStep: i + 1,
      exportTotal: total,
    });
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('帧图片编码失败'))),
        mime,
        imageFormat === 'jpg' ? options.jpgQuality : undefined
      );
    });
    zip.file(`${baseName}_${String(i + 1).padStart(3, '0')}.${imageFormat}`, blob);
    onProgress?.(i + 1, total, `正在打包第 ${i + 1}/${total} 帧`);
    if (i % 4 === 0) await yieldToMainThread();
  }

  onProgress?.(total, total, '正在生成 ZIP 压缩包…');
  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const filename = `${baseName}_images.zip`;
  triggerBlobDownload(zipBlob, filename);
  return filename;
}

/** Probe the best Keynote / PowerPoint / WeChat compatible H.264 WebCodecs config */
async function findSupportedAvcConfig(
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }

  // Baseline & Main profile H.264 (yuv420p) — universal compatibility on macOS QuickTime, Keynote, PPT & WeChat
  const codecs = ['avc1.42001f', 'avc1.4d002a', 'avc1.640028', 'avc1.42E01E'];
  const accelModes: HardwareAcceleration[] = ['prefer-hardware', 'no-preference', 'prefer-software'];

  for (const codec of codecs) {
    for (const hardwareAcceleration of accelModes) {
      const config: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration,
        avc: { format: 'avc' },
      };
      try {
        const support = await VideoEncoder.isConfigSupported(config);
        if (support.supported) {
          return support.config ?? config;
        }
      } catch {
        // Try next codec / acceleration option
      }
    }
  }
  return null;
}

/** Fallback video recording when WebCodecs H.264 is unavailable */
async function exportVideoFallbackMediaRecorder(
  series: DicomSeries,
  state: SeriesViewState,
  options: ExportOptions,
  targetFps: number,
  onProgress?: ProgressCallback
): Promise<{ blob: Blob; ext: 'mp4' | 'webm'; fallbackUsed: boolean }> {
  const canvas = document.createElement('canvas');
  const total = state.outFrame - state.inFrame + 1;
  await renderSeriesFrame(series, state.inFrame, state, options, canvas, {
    ensureEvenDimensions: true,
    exportStep: 1,
    exportTotal: total,
  });

  const candidates = [
    { mime: 'video/mp4;codecs=avc1', ext: 'mp4' as const },
    { mime: 'video/mp4', ext: 'mp4' as const },
    { mime: 'video/webm;codecs=vp9', ext: 'webm' as const },
    { mime: 'video/webm', ext: 'webm' as const },
  ];
  const picked = candidates.find((c) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mime));
  if (!picked) {
    throw new Error('当前浏览器不支持 WebCodecs 或 MediaRecorder 视频编码，请使用最新版 Chrome 或 Safari。');
  }

  const stream = canvas.captureStream(targetFps);
  const recorder = new MediaRecorder(stream, {
    mimeType: picked.mime,
    videoBitsPerSecond: 4_000_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const done = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: picked.mime }));
    recorder.onerror = () => reject(new Error('备用视频录制失败'));
  });

  recorder.start();
  const frameIntervalMs = Math.round(1000 / targetFps);
  for (let i = 0; i < total; i++) {
    const fIdx = state.inFrame + i;
    await renderSeriesFrame(series, fIdx, state, options, canvas, {
      ensureEvenDimensions: true,
      exportStep: i + 1,
      exportTotal: total,
    });
    onProgress?.(i + 1, total, `备用录制第 ${i + 1}/${total} 帧`);
    await new Promise((r) => setTimeout(r, frameIntervalMs));
  }

  recorder.stop();
  const blob = await done;
  return { blob, ext: picked.ext, fallbackUsed: true };
}

/**
 * Encode trimmed sequence to a standard H.264 MP4 Blob using hardware-accelerated WebCodecs + mp4-muxer.
 * 100% compatible with macOS QuickTime, Keynote, PowerPoint, and WeChat.
 */
export async function exportMp4Blob(
  series: DicomSeries,
  state: SeriesViewState,
  options: ExportOptions,
  onProgress?: ProgressCallback
): Promise<{ blob: Blob; ext: 'mp4' | 'webm'; fallbackUsed: boolean }> {
  const targetFps = resolveExportFps(series, options);
  const total = state.outFrame - state.inFrame + 1;
  const canvas = document.createElement('canvas');

  // Render first frame to lock exact even output dimensions
  const { width, height } = await renderSeriesFrame(series, state.inFrame, state, options, canvas, {
    ensureEvenDimensions: true,
    exportStep: 1,
    exportTotal: total,
  });

  const bitrateMap = {
    standard: 2_500_000,
    high: 5_000_000,
    presentation: 8_000_000,
  };
  const bitrate = bitrateMap[options.mp4Quality];
  const avcConfig = await findSupportedAvcConfig(width, height, targetFps, bitrate);

  if (!avcConfig) {
    return exportVideoFallbackMediaRecorder(series, state, options, targetFps, onProgress);
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
    fastStart: 'in-memory',
  });

  let encodeError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });

  encoder.configure(avcConfig);

  const frameDurationUs = Math.round(1_000_000 / targetFps);
  const keyFrameInterval = Math.max(1, Math.round(targetFps));

  for (let i = 0; i < total; i++) {
    if (encodeError) throw encodeError;
    const fIdx = state.inFrame + i;
    if (i > 0) {
      await renderSeriesFrame(series, fIdx, state, options, canvas, {
        ensureEvenDimensions: true,
        exportStep: i + 1,
        exportTotal: total,
      });
    }

    const timestampUs = i * frameDurationUs;
    const vf = new VideoFrame(canvas, {
      timestamp: timestampUs,
      duration: frameDurationUs,
    });

    encoder.encode(vf, { keyFrame: i % keyFrameInterval === 0 });
    vf.close();

    // Backpressure guard so memory stays flat on long sequences
    if (encoder.encodeQueueSize > 8) {
      await encoder.flush();
    }

    onProgress?.(i + 1, total, `H.264 编码第 ${i + 1}/${total} 帧`);
    if (i % 5 === 0) await yieldToMainThread();
  }

  await encoder.flush();
  encoder.close();
  if (encodeError) throw encodeError;

  muxer.finalize();
  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  return { blob, ext: 'mp4', fallbackUsed: false };
}

/** Encode trimmed sequence to an optimized looping GIF Blob via gifenc */
export async function exportGifBlob(
  series: DicomSeries,
  state: SeriesViewState,
  options: ExportOptions,
  onProgress?: ProgressCallback
): Promise<Blob> {
  const targetFps = resolveExportFps(series, options);
  const total = state.outFrame - state.inFrame + 1;
  const canvas = document.createElement('canvas');
  const maxWidth = options.gifMaxWidth > 0 ? options.gifMaxWidth : undefined;
  const maxColors = options.gifQuality === 'compact' ? 64 : options.gifQuality === 'balanced' ? 128 : 256;
  const quantFormat = options.gifQuality === 'compact' ? 'rgb444' : 'rgb565';
  const delayMs = Math.max(20, Math.round(1000 / targetFps));

  const gif = GIFEncoder();

  for (let i = 0; i < total; i++) {
    const fIdx = state.inFrame + i;
    const { width, height } = await renderSeriesFrame(series, fIdx, state, options, canvas, {
      maxWidth,
      exportStep: i + 1,
      exportTotal: total,
    });

    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const palette = quantize(rgba, maxColors, { format: quantFormat });
    const indexed = applyPalette(rgba, palette, quantFormat);

    gif.writeFrame(indexed, width, height, {
      palette,
      delay: delayMs,
      repeat: 0,
    });

    onProgress?.(i + 1, total, `GIF 编码第 ${i + 1}/${total} 帧 (${width}×${height})`);
    if (i % 3 === 0) await yieldToMainThread();
  }

  gif.finish();
  const rawBytes = gif.bytes();
  const copy = new Uint8Array(rawBytes.byteLength);
  copy.set(rawBytes);
  return new Blob([copy], { type: 'image/gif' });
}

/** Batch-export multiple selected series into a single ZIP of MP4s or GIFs */
export async function exportBatchZip(
  items: Array<{ series: DicomSeries; state: SeriesViewState }>,
  format: 'mp4' | 'gif',
  options: ExportOptions,
  onProgress?: ProgressCallback
): Promise<string> {
  const zip = new JSZip();
  const totalSeries = items.length;

  for (let sIdx = 0; sIdx < totalSeries; sIdx++) {
    const { series, state } = items[sIdx];
    const baseName = buildExportBaseName(series, state.inFrame, state.outFrame);
    const prefix = `[${sIdx + 1}/${totalSeries}] #${series.seriesNumber}`;

    if (format === 'mp4') {
      const { blob, ext } = await exportMp4Blob(series, state, options, (cur, tot) => {
        onProgress?.(sIdx * 100 + Math.round((cur / Math.max(1, tot)) * 100), totalSeries * 100, `${prefix} · MP4 ${cur}/${tot}帧`);
      });
      zip.file(`${baseName}.${ext}`, blob);
    } else {
      const blob = await exportGifBlob(series, state, options, (cur, tot) => {
        onProgress?.(sIdx * 100 + Math.round((cur / Math.max(1, tot)) * 100), totalSeries * 100, `${prefix} · GIF ${cur}/${tot}帧`);
      });
      zip.file(`${baseName}.gif`, blob);
    }
  }

  onProgress?.(totalSeries * 100, totalSeries * 100, '正在打包批量导出 ZIP…');
  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const filename = `RadiLite_TAVR_Batch_${format.toUpperCase()}_${stamp}.zip`;
  triggerBlobDownload(zipBlob, filename);
  return filename;
}
