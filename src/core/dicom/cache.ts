import type { DecodedFrame, DicomSeries } from '../../types/dicom';
import { frameToImageData } from './decoders';

/**
 * Lightweight LRU decoded frame cache so multi-frame DSA cine playback
 * stays locked at 15–30fps after the first pass without leaking memory.
 */
class FrameCache {
  private map = new Map<string, DecodedFrame>();
  private maxEntries = 240;

  async getOrDecode(key: string, loader: () => Promise<DecodedFrame>): Promise<DecodedFrame> {
    const hit = this.map.get(key);
    if (hit) {
      // Refresh LRU position
      this.map.delete(key);
      this.map.set(key, hit);
      return hit;
    }
    const decoded = await loader();
    this.map.set(key, decoded);
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) {
        this.map.delete(oldest);
      }
    }
    return decoded;
  }

  clear(): void {
    this.map.clear();
  }
}

export const frameCache = new FrameCache();

/** Generate a crisp dark-background thumbnail data URL from a series' representative middle frame */
export async function generateSeriesThumbnail(series: DicomSeries): Promise<string> {
  if (series.frames.length === 0) return '';
  const targetIdx =
    series.group === 'DSA'
      ? Math.min(series.frames.length - 1, Math.floor(series.frames.length * 0.42))
      : Math.floor(series.frames.length * 0.5);

  const frameSource = series.frames[targetIdx];
  const decoded = await frameCache.getOrDecode(frameSource.id, frameSource.decode);
  const imgData = frameToImageData(decoded, series.defaultWL);

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = decoded.width;
  srcCanvas.height = decoded.height;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) return '';
  srcCtx.putImageData(imgData, 0, 0);

  const thumbSize = 96;
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = thumbSize;
  thumbCanvas.height = thumbSize;
  const tCtx = thumbCanvas.getContext('2d');
  if (!tCtx) return '';

  tCtx.fillStyle = '#000000';
  tCtx.fillRect(0, 0, thumbSize, thumbSize);
  const scale = Math.min(thumbSize / decoded.width, thumbSize / decoded.height);
  const dw = decoded.width * scale;
  const dh = decoded.height * scale;
  tCtx.drawImage(srcCanvas, (thumbSize - dw) / 2, (thumbSize - dh) / 2, dw, dh);

  return thumbCanvas.toDataURL('image/jpeg', 0.82);
}
