import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Contrast,
  Crop,
  FlipVertical2,
  MousePointer2,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { frameCache } from '../core/dicom/cache';
import { composeFrameToCanvas } from '../core/dicom/decoders';
import type { CropRect, DecodedFrame, DicomSeries, EdgeMask, WindowLevel } from '../types/dicom';

export type ViewportTool = 'browse' | 'wl' | 'crop';

interface DicomViewportProps {
  series: DicomSeries;
  currentFrame: number;
  inFrame: number;
  outFrame: number;
  effectiveFps: number;
  wl: WindowLevel;
  crop: CropRect | null;
  edgeMask: EdgeMask;
  showOverlay: boolean;
  showPhi: boolean;
  onStepFrame: (delta: number) => void;
  onUpdateWL: (wl: WindowLevel) => void;
  onResetWL: () => void;
  onUpdateCrop: (crop: CropRect | null) => void;
  onUpdateEdgeMask: (mask: EdgeMask) => void;
  onApplyPrivacyToAll: (mask: EdgeMask, crop: CropRect | null) => void;
}

const CTA_PRESETS: Array<{ name: string; width: number; center: number }> = [
  { name: '血管窗', width: 700, center: 160 },
  { name: '纵隔窗', width: 350, center: 40 },
  { name: '骨窗', width: 1800, center: 400 },
  { name: '肺窗', width: 1500, center: -600 },
];

const DEFAULT_CROP: CropRect = { x: 0.08, y: 0.08, width: 0.84, height: 0.84 };

export const DicomViewport: React.FC<DicomViewportProps> = ({
  series,
  currentFrame,
  inFrame,
  outFrame,
  effectiveFps,
  wl,
  crop,
  edgeMask,
  showOverlay,
  showPhi,
  onStepFrame,
  onUpdateWL,
  onResetWL,
  onUpdateCrop,
  onUpdateEdgeMask,
  onApplyPrivacyToAll,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [tool, setTool] = useState<ViewportTool>('browse');
  const [maskPopoverOpen, setMaskPopoverOpen] = useState(false);
  const [decodedFrame, setDecodedFrame] = useState<DecodedFrame | null>(null);
  const [decodeError, setDecodeError] = useState<string | null>(null);

  // Local draft crop when actively editing the crop rectangle
  const activeCrop = crop ?? DEFAULT_CROP;
  const isEditingCrop = tool === 'crop';

  // Decode current frame (with LRU cache)
  useEffect(() => {
    let cancelled = false;
    const frameSource = series.frames[currentFrame];
    if (!frameSource) return;

    setDecodeError(null);
    frameCache
      .getOrDecode(frameSource.id, frameSource.decode)
      .then((frame) => {
        if (!cancelled) {
          setDecodedFrame(frame);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDecodeError(err instanceof Error ? err.message : '当前帧解码失败');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [series, currentFrame]);

  // Render decoded frame onto canvas whenever frame, W/L, mask, or crop changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !decodedFrame) return;

    try {
      composeFrameToCanvas(decodedFrame, canvas, {
        wl,
        // Show full uncropped frame while actively positioning the crop rectangle
        crop: isEditingCrop ? null : crop,
        edgeMask,
      });
    } catch {
      // Ignore transient canvas errors
    }
  }, [decodedFrame, wl, crop, edgeMask, isEditingCrop]);

  // Scroll wheel frame stepping (classic RadiAnt UX)
  const handleWheel = (e: React.WheelEvent) => {
    if (series.frameCount <= 1) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? 1 : -1;
    onStepFrame(delta);
  };

  // Pointer drag for W/L (left-drag in 'wl' mode OR right-click drag anytime!)
  const handleStagePointerDown = (e: React.PointerEvent) => {
    const isRightButton = e.button === 2;
    const shouldAdjustWL = isRightButton || (tool === 'wl' && e.button === 0);
    if (!shouldAdjustWL) return;

    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = wl.width;
    const startC = wl.center;
    // Scale sensitivity gently to dynamic range (12-bit CTA vs 8-bit DSA)
    const sensitivity = Math.max(0.6, Math.min(6, Math.max(startW, 180) / 220));

    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const nextW = Math.max(10, Math.round(startW + dx * sensitivity * 1.4));
      const nextC = Math.round(startC + dy * sensitivity * 1.1);
      onUpdateWL({ ...wl, width: nextW, center: nextC });
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  // Interactive crop box dragging & resizing
  const startCropDrag = (
    action: 'move' | 'nw' | 'ne' | 'sw' | 'se',
    e: React.PointerEvent
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...activeCrop };
    const minSize = 0.14;

    const handleMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / Math.max(1, rect.width);
      const dy = (ev.clientY - startY) / Math.max(1, rect.height);

      let { x, y, width, height } = orig;

      if (action === 'move') {
        x = Math.max(0, Math.min(1 - width, orig.x + dx));
        y = Math.max(0, Math.min(1 - height, orig.y + dy));
      } else {
        if (action.includes('w')) {
          const newX = Math.max(0, Math.min(orig.x + orig.width - minSize, orig.x + dx));
          width = orig.width + (orig.x - newX);
          x = newX;
        }
        if (action.includes('e')) {
          width = Math.max(minSize, Math.min(1 - orig.x, orig.width + dx));
        }
        if (action.includes('n')) {
          const newY = Math.max(0, Math.min(orig.y + orig.height - minSize, orig.y + dy));
          height = orig.height + (orig.y - newY);
          y = newY;
        }
        if (action.includes('s')) {
          height = Math.max(minSize, Math.min(1 - orig.y, orig.height + dy));
        }
      }

      onUpdateCrop({
        x: Math.round(x * 1000) / 1000,
        y: Math.round(y * 1000) / 1000,
        width: Math.round(width * 1000) / 1000,
        height: Math.round(height * 1000) / 1000,
      });
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const hasMask = edgeMask.top > 0 || edgeMask.bottom > 0 || edgeMask.left > 0 || edgeMask.right > 0;
  const hasCrop = crop !== null;
  const isTrimmed = inFrame > 0 || outFrame < series.frameCount - 1;

  return (
    <>
      {/* Dedicated Compact Toolbar (docked cleanly above canvas so corner overlays never collide) */}
      <div className="viewport-toolbar" role="toolbar" aria-label="影像工具栏">
        <button
          type="button"
          className={`btn btn-ghost btn-sm ${tool === 'browse' ? 'btn-active' : ''}`}
          onClick={() => {
            setTool('browse');
            setMaskPopoverOpen(false);
          }}
          title="浏览模式（滚轮切帧，右键拖拽可随时调亮度/对比度）"
        >
          <MousePointer2 size={13} />
          <span>浏览</span>
        </button>

        <button
          type="button"
          id="btn-tool-wl"
          className={`btn btn-ghost btn-sm ${tool === 'wl' ? 'btn-active' : ''}`}
          onClick={() => {
            setTool(tool === 'wl' ? 'browse' : 'wl');
            setMaskPopoverOpen(false);
          }}
          title="亮度 / 对比度（窗宽窗位）：在画面上按住拖拽调节"
        >
          <Contrast size={13} />
          <span>亮度/对比度</span>
        </button>

        <button
          type="button"
          id="btn-tool-mask"
          className={`btn btn-ghost btn-sm ${maskPopoverOpen || hasMask ? 'btn-active' : ''}`}
          onClick={() => {
            setMaskPopoverOpen((v) => !v);
            if (tool === 'crop') setTool('browse');
          }}
          title="遮挡顶部或边缘烧录的患者姓名/医院信息"
        >
          <Shield size={13} />
          <span>边缘遮罩{hasMask ? ' ●' : ''}</span>
        </button>

        <button
          type="button"
          id="btn-tool-crop"
          className={`btn btn-ghost btn-sm ${tool === 'crop' || hasCrop ? 'btn-active' : ''}`}
          onClick={() => {
            setMaskPopoverOpen(false);
            if (tool === 'crop') {
              setTool('browse');
            } else {
              if (!crop) onUpdateCrop(DEFAULT_CROP);
              setTool('crop');
            }
          }}
          title="自由框选裁剪画面区域"
        >
          <Crop size={13} />
          <span>裁剪{hasCrop ? ' ●' : ''}</span>
        </button>

        <div className="toolbar-divider" />

        <button
          type="button"
          className={`btn btn-ghost btn-sm ${wl.invert ? 'btn-active' : ''}`}
          onClick={() => onUpdateWL({ ...wl, invert: !wl.invert })}
          title="反色显示"
        >
          <FlipVertical2 size={13} />
          <span>反色</span>
        </button>

        {series.group === 'CTA' && (
          <>
            <div className="toolbar-divider" />
            {CTA_PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                className={`btn btn-ghost btn-sm ${
                  Math.abs(wl.width - p.width) < 15 && Math.abs(wl.center - p.center) < 15 ? 'btn-active' : ''
                }`}
                onClick={() => onUpdateWL({ width: p.width, center: p.center, invert: wl.invert })}
                title={`CTA ${p.name} (W:${p.width} L:${p.center})`}
              >
                {p.name}
              </button>
            ))}
          </>
        )}

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            onResetWL();
            onUpdateCrop(null);
            onUpdateEdgeMask({ top: 0, bottom: 0, left: 0, right: 0 });
            setTool('browse');
            setMaskPopoverOpen(false);
          }}
          title="重置亮度对比度、裁剪与遮罩"
        >
          <RotateCcw size={13} />
          <span>重置</span>
        </button>
      </div>

      {/* Edge Privacy Mask Popover */}
      {maskPopoverOpen && (
        <div className="mask-popover" role="dialog" aria-label="边缘隐私黑框遮罩设置">
          <div className="mask-popover-head">
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <SlidersHorizontal size={13} color="var(--accent)" />
              边缘隐私遮罩（遮挡烧录水印）
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => setMaskPopoverOpen(false)}
              aria-label="关闭遮罩设置"
            >
              <X size={13} />
            </button>
          </div>

          <div className="mask-presets">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onUpdateEdgeMask({ top: 0, bottom: 0, left: 0, right: 0 })}
            >
              关闭
            </button>
            <button
              type="button"
              id="btn-mask-top6"
              className="btn btn-sm btn-active"
              onClick={() => onUpdateEdgeMask({ top: 0.06, bottom: 0, left: 0, right: 0 })}
            >
              遮顶部 6%
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onUpdateEdgeMask({ top: 0.08, bottom: 0.08, left: 0, right: 0 })}
            >
              遮上下 8%
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onUpdateEdgeMask({ top: 0.06, bottom: 0.06, left: 0.05, right: 0.05 })}
            >
              四周 6%
            </button>
          </div>

          {(['top', 'bottom', 'left', 'right'] as const).map((side) => {
            const labels = { top: '顶部', bottom: '底部', left: '左侧', right: '右侧' };
            const pct = Math.round(edgeMask[side] * 100);
            return (
              <label key={side} className="mask-slider-row">
                <span>{labels[side]}</span>
                <input
                  type="range"
                  min={0}
                  max={30}
                  step={1}
                  value={pct}
                  onChange={(e) =>
                    onUpdateEdgeMask({ ...edgeMask, [side]: Number(e.target.value) / 100 })
                  }
                />
                <span className="mono" style={{ textAlign: 'right' }}>
                  {pct}%
                </span>
              </label>
            );
          })}

          <button
            type="button"
            className="btn btn-sm"
            style={{ width: '100%' }}
            onClick={() => {
              onApplyPrivacyToAll(edgeMask, crop);
              setMaskPopoverOpen(false);
            }}
          >
            将当前遮罩/裁剪应用到全部序列
          </button>
        </div>
      )}

      <div
        className="viewport-area"
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      >
        {/* Diagnostic Canvas Stage */}
        <div
          ref={stageRef}
          className={`canvas-stage ${tool === 'wl' ? 'mode-wl' : ''} ${tool === 'crop' ? 'mode-crop' : ''}`}
          onPointerDown={handleStagePointerDown}
        >
          {decodeError ? (
            <div style={{ padding: 24, textAlign: 'center', maxWidth: 380, color: '#fca5a5' }}>
              <p style={{ margin: '0 0 6px', fontWeight: 600 }}>无法解码当前影像帧</p>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>{decodeError}</p>
            </div>
          ) : (
            <canvas ref={canvasRef} className="dicom-canvas" />
          )}

          {/* Interactive Crop Box */}
          {isEditingCrop && !decodeError && (
            <div className="crop-overlay">
              <div
                className="crop-box"
                style={{
                  left: `${activeCrop.x * 100}%`,
                  top: `${activeCrop.y * 100}%`,
                  width: `${activeCrop.width * 100}%`,
                  height: `${activeCrop.height * 100}%`,
                }}
                onPointerDown={(e) => startCropDrag('move', e)}
              >
                <div className="crop-handle nw" onPointerDown={(e) => startCropDrag('nw', e)} />
                <div className="crop-handle ne" onPointerDown={(e) => startCropDrag('ne', e)} />
                <div className="crop-handle sw" onPointerDown={(e) => startCropDrag('sw', e)} />
                <div className="crop-handle se" onPointerDown={(e) => startCropDrag('se', e)} />
              </div>
            </div>
          )}
        </div>

        {/* Crop Mode Confirm Hint Bar */}
        {isEditingCrop && (
          <div className="crop-hint-bar">
            <span>拖动选框或四角调整导出区域</span>
            <button
              type="button"
              className="btn btn-accent btn-sm"
              onClick={() => setTool('browse')}
            >
              <Check size={12} />
              <span>完成裁剪</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                onApplyPrivacyToAll(edgeMask, activeCrop);
                setTool('browse');
              }}
            >
              应用到全部序列
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                onUpdateCrop(null);
                setTool('browse');
              }}
            >
              取消裁剪
            </button>
          </div>
        )}

        {/* RadiAnt Corner Metadata Overlays */}
        {showOverlay && (
          <>
            <div className="corner-overlay corner-tl">
              {showPhi ? (
                <>
                  <div className="corner-phi-warn">
                    {series.patientName || 'UNKNOWN PATIENT'}
                  </div>
                  <div className="corner-phi-warn">
                    ID: {series.patientId || '-'} {series.patientSex} {series.patientAge}
                  </div>
                  {series.institutionName && <div>{series.institutionName}</div>}
                  {series.studyDate && <div>{series.studyDate}</div>}
                </>
              ) : (
                <>
                  <div className="corner-safe-tag">DE-IDENTIFIED · 隐私脱敏</div>
                  <div>#{series.seriesNumber} {series.seriesDescription}</div>
                </>
              )}
            </div>

            <div className="corner-overlay corner-tr">
              <div>
                {series.modality} · {series.columns}×{series.rows}
              </div>
              {series.acquisitionTime && <div>Time: {series.acquisitionTime}</div>}
              {series.sliceThickness && <div>Slice: {series.sliceThickness} mm</div>}
              {series.kvp && <div>{series.kvp} kVp</div>}
            </div>

            <div className="corner-overlay corner-bl">
              {series.angle.label && (
                <div className="corner-angle-emphasis">{series.angle.label}</div>
              )}
              <div>
                W: {wl.width} &nbsp; L: {wl.center}
                {wl.invert ? ' · INV' : ''}
              </div>
              {(hasMask || hasCrop) && (
                <div style={{ color: '#86efac' }}>
                  {hasMask ? '隐私遮罩已启' : ''}
                  {hasMask && hasCrop ? ' · ' : ''}
                  {hasCrop ? '画面裁剪已启' : ''}
                </div>
              )}
            </div>

            <div className="corner-overlay corner-br">
              <div>
                Frame {currentFrame + 1} / {series.frameCount}
              </div>
              <div>{effectiveFps} fps</div>
              {isTrimmed && (
                <div style={{ color: 'var(--accent-hover)' }}>
                  Range [{inFrame + 1}–{outFrame + 1}]
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
};
