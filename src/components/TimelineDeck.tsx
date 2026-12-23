import React, { useCallback, useRef } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
  Scissors,
} from 'lucide-react';

interface TimelineDeckProps {
  frameCount: number;
  currentFrame: number;
  inFrame: number;
  outFrame: number;
  isPlaying: boolean;
  nativeFps: number;
  speedMultiplier: number;
  onSeek: (frame: number) => void;
  onSetInFrame: (frame: number) => void;
  onSetOutFrame: (frame: number) => void;
  onResetTrim: () => void;
  onTogglePlay: () => void;
  onStep: (delta: number) => void;
  onSpeedChange: (speed: number) => void;
  onQuickSnapshot: () => void;
}

const SPEED_PRESETS = [0.25, 0.5, 1, 1.5, 2];

export const TimelineDeck: React.FC<TimelineDeckProps> = ({
  frameCount,
  currentFrame,
  inFrame,
  outFrame,
  isPlaying,
  nativeFps,
  speedMultiplier,
  onSeek,
  onSetInFrame,
  onSetOutFrame,
  onResetTrim,
  onTogglePlay,
  onStep,
  onSpeedChange,
  onQuickSnapshot,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const maxIdx = Math.max(0, frameCount - 1);

  const clientXToFrame = useCallback(
    (clientX: number): number => {
      const el = trackRef.current;
      if (!el || maxIdx === 0) return 0;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return Math.round(ratio * maxIdx);
    },
    [maxIdx]
  );

  const startDrag = (mode: 'playhead' | 'in' | 'out', e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const applyAt = (clientX: number) => {
      const f = clientXToFrame(clientX);
      if (mode === 'playhead') {
        onSeek(f);
      } else if (mode === 'in') {
        const clamped = Math.min(f, outFrame);
        onSetInFrame(clamped);
        onSeek(clamped);
      } else {
        const clamped = Math.max(f, inFrame);
        onSetOutFrame(clamped);
        onSeek(clamped);
      }
    };

    applyAt(e.clientX);

    const handleMove = (ev: PointerEvent) => applyAt(ev.clientX);
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const toPct = (frame: number) => (maxIdx === 0 ? 0 : (frame / maxIdx) * 100);
  const inPct = toPct(inFrame);
  const outPct = maxIdx === 0 ? 100 : toPct(outFrame);
  const curPct = toPct(currentFrame);
  const isTrimmed = inFrame > 0 || outFrame < maxIdx;
  const effectiveFps = Math.round(nativeFps * speedMultiplier * 10) / 10;
  const selectedSpan = outFrame - inFrame + 1;

  return (
    <div className="timeline-deck" aria-label="播放与起止帧裁剪控制条">
      {/* Dual-handle In/Out Scrubber */}
      <div className="scrubber-row">
        <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)', minWidth: 66 }}>
          起 {inFrame + 1} · 止 {outFrame + 1}
        </span>

        <div
          ref={trackRef}
          className="trim-track-wrap"
          onPointerDown={(e) => startDrag('playhead', e)}
          title="拖动定位播放帧，拖动两端蓝色滑块设置导出起止区间"
        >
          <div className="trim-rail">
            <div
              className="trim-active-span"
              style={{ left: `${inPct}%`, width: `${Math.max(1, outPct - inPct)}%` }}
            />
          </div>

          <div className="trim-playhead" style={{ left: `${curPct}%` }} />

          <div
            className="trim-handle"
            style={{ left: `${inPct}%` }}
            onPointerDown={(e) => startDrag('in', e)}
            title={`起点帧: ${inFrame + 1} (快捷键 I)`}
            role="slider"
            aria-label="导出起始帧"
            aria-valuemin={1}
            aria-valuemax={frameCount}
            aria-valuenow={inFrame + 1}
          />
          <div
            className="trim-handle"
            style={{ left: `${outPct}%` }}
            onPointerDown={(e) => startDrag('out', e)}
            title={`终点帧: ${outFrame + 1} (快捷键 O)`}
            role="slider"
            aria-label="导出结束帧"
            aria-valuemin={1}
            aria-valuemax={frameCount}
            aria-valuenow={outFrame + 1}
          />
        </div>

        <div className="transport-group">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onSetInFrame(Math.min(currentFrame, outFrame))}
            title="将当前帧设为起点 (I)"
          >
            <Scissors size={11} />
            <span>设起点</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onSetOutFrame(Math.max(currentFrame, inFrame))}
            title="将当前帧设为终点 (O)"
          >
            <span>设终点</span>
          </button>
          {isTrimmed && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onResetTrim}
              title="恢复全部帧范围"
            >
              <RotateCcw size={11} />
            </button>
          )}
        </div>
      </div>

      {/* Transport & Speed Controls */}
      <div className="transport-row">
        <div className="transport-group">
          <button
            type="button"
            id="btn-prev-frame"
            className="btn btn-icon"
            onClick={() => onStep(-1)}
            disabled={frameCount <= 1}
            title="上一帧 (←)"
            aria-label="上一帧"
          >
            <ChevronLeft size={16} />
          </button>

          <button
            type="button"
            id="btn-play-toggle"
            className={`btn ${isPlaying ? 'btn-active' : 'btn-accent'}`}
            style={{ minWidth: 82 }}
            onClick={onTogglePlay}
            disabled={frameCount <= 1}
            title="播放 / 暂停 (空格)"
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
            <span>{isPlaying ? '暂停' : '播放'}</span>
          </button>

          <button
            type="button"
            id="btn-next-frame"
            className="btn btn-icon"
            onClick={() => onStep(1)}
            disabled={frameCount <= 1}
            title="下一帧 (→)"
            aria-label="下一帧"
          >
            <ChevronRight size={16} />
          </button>

          <div className="frame-readout mono">
            {currentFrame + 1} / {frameCount}
          </div>
        </div>

        <div className="transport-group">
          <div className="speed-pills" role="group" aria-label="播放倍速">
            {SPEED_PRESETS.map((sp) => (
              <button
                key={sp}
                type="button"
                className={`speed-pill ${speedMultiplier === sp ? 'active' : ''}`}
                onClick={() => onSpeedChange(sp)}
                title={`${sp}x 播放速度 (${Math.round(nativeFps * sp * 10) / 10} fps)`}
              >
                {sp}x
              </button>
            ))}
          </div>
          <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)', minWidth: 86 }}>
            {effectiveFps} fps · {selectedSpan}帧
          </span>
        </div>

        <div className="transport-group">
          <span className="shortcut-hint mono">Space 播放 · ←/→ 逐帧 · I/O 裁剪</span>
          <button
            type="button"
            id="btn-quick-snapshot"
            className="btn"
            onClick={onQuickSnapshot}
            title="一键导出当前脱敏帧为高清 PNG"
          >
            <Camera size={14} />
            <span>截当前帧 PNG</span>
          </button>
        </div>
      </div>
    </div>
  );
};
