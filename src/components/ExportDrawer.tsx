import React from 'react';
import {
  Download,
  FileArchive,
  Film,
  Image as ImageIcon,
  Layers,
  Lock,
  Sparkles,
  X,
} from 'lucide-react';
import { resolveExportFps } from '../core/export/exporter';
import type {
  DicomSeries,
  ExportFormat,
  ExportOptions,
  ExportProgress,
  SeriesViewState,
} from '../types/dicom';

interface ExportDrawerProps {
  mode: 'single' | 'batch';
  onModeChange: (mode: 'single' | 'batch') => void;
  activeSeries: DicomSeries;
  activeState: SeriesViewState;
  checkedSeries: DicomSeries[];
  options: ExportOptions;
  onOptionsChange: (next: ExportOptions) => void;
  progress: ExportProgress;
  onExportSingle: () => void;
  onExportBatch: (format: 'mp4' | 'gif') => void;
  onClose: () => void;
}

const SPEED_CHOICES = [
  { label: '0.25x 极慢', value: 0.25 },
  { label: '0.5x 慢放', value: 0.5 },
  { label: '1x 原速', value: 1 },
  { label: '1.5x 加速', value: 1.5 },
  { label: '2x 倍速', value: 2 },
];

export const ExportDrawer: React.FC<ExportDrawerProps> = ({
  mode,
  onModeChange,
  activeSeries,
  activeState,
  checkedSeries,
  options,
  onOptionsChange,
  progress,
  onExportSingle,
  onExportBatch,
  onClose,
}) => {
  const frameSpan = activeState.outFrame - activeState.inFrame + 1;
  const targetFps = resolveExportFps(activeSeries, options);
  const estDurationSec = Math.round((frameSpan / Math.max(1, targetFps)) * 10) / 10;

  const isVideoOrGif = options.format === 'mp4' || options.format === 'gif';
  const isImageFormat = options.format === 'png' || options.format === 'jpg';
  const isZipImages = options.format === 'zip-png' || options.format === 'zip-jpg';

  const hasMask =
    activeState.edgeMask.top > 0 ||
    activeState.edgeMask.bottom > 0 ||
    activeState.edgeMask.left > 0 ||
    activeState.edgeMask.right > 0;
  const hasCrop = activeState.crop !== null;

  const update = (patch: Partial<ExportOptions>) => onOptionsChange({ ...options, ...patch });

  const formatCards: Array<{
    id: ExportFormat;
    title: string;
    sub: string;
    icon: React.ReactNode;
  }> = [
    { id: 'mp4', title: 'MP4 视频', sub: 'H.264 · PPT/微信', icon: <Film size={14} color="var(--accent)" /> },
    { id: 'gif', title: 'GIF 动图', sub: '循环动图 · 轻体积', icon: <Sparkles size={14} color="var(--accent)" /> },
    { id: 'png', title: '当前帧 PNG', sub: '无损高清截图', icon: <ImageIcon size={14} color="#94a3b8" /> },
    { id: 'zip-png', title: '序列图片包', sub: '区间帧打包 ZIP', icon: <FileArchive size={14} color="#94a3b8" /> },
  ];

  const batchFormat: 'mp4' | 'gif' = options.format === 'gif' ? 'gif' : 'mp4';

  return (
    <aside className="export-drawer" aria-label="媒体导出面板">
      <div className="export-header">
        <h2>导出脱敏影像</h2>
        <button type="button" className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="收起导出面板">
          <X size={15} />
        </button>
      </div>

      {/* Mode Switcher: Current vs Batch */}
      <div style={{ padding: '10px 14px 0' }}>
        <div className="filter-tabs" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <button
            type="button"
            className={`filter-tab ${mode === 'single' ? 'active' : ''}`}
            onClick={() => onModeChange('single')}
          >
            当前序列
          </button>
          <button
            type="button"
            className={`filter-tab ${mode === 'batch' ? 'active' : ''}`}
            onClick={() => onModeChange('batch')}
          >
            批量导出 ({checkedSeries.length})
          </button>
        </div>
      </div>

      <div className="export-body">
        {/* Privacy Lock Confirmation */}
        <div className="privacy-lock-box">
          <Lock size={14} style={{ flexShrink: 0 }} />
          <span>患者姓名、ID 与检查日期已自动剥离，仅导出脱敏画面</span>
        </div>

        {/* Format Picker */}
        <div className="export-section">
          <span className="section-label">{mode === 'batch' ? '批量导出格式' : '导出格式'}</span>
          {mode === 'batch' ? (
            <div className="format-grid">
              <button
                type="button"
                className={`format-card ${batchFormat === 'mp4' ? 'active' : ''}`}
                onClick={() => update({ format: 'mp4' })}
              >
                <span className="format-card-title">
                  <Film size={14} color="var(--accent)" />
                  批量 MP4 (ZIP)
                </span>
                <span className="format-card-sub">每段序列导出为 H.264</span>
              </button>
              <button
                type="button"
                className={`format-card ${batchFormat === 'gif' ? 'active' : ''}`}
                onClick={() => update({ format: 'gif' })}
              >
                <span className="format-card-title">
                  <Sparkles size={14} color="var(--accent)" />
                  批量 GIF (ZIP)
                </span>
                <span className="format-card-sub">每段序列导出为循环动图</span>
              </button>
            </div>
          ) : (
            <div className="format-grid">
              {formatCards.map((c) => {
                const isActive =
                  options.format === c.id ||
                  (c.id === 'png' && options.format === 'jpg') ||
                  (c.id === 'zip-png' && options.format === 'zip-jpg');
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`format-card ${isActive ? 'active' : ''}`}
                    onClick={() => update({ format: c.id })}
                  >
                    <span className="format-card-title">
                      {c.icon}
                      {c.title}
                    </span>
                    <span className="format-card-sub">{c.sub}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* PNG vs JPG sub-selector when image or zip-images chosen */}
        {mode === 'single' && (isImageFormat || isZipImages) && (
          <div className="export-section">
            <span className="section-label">图片格式</span>
            <div className="filter-tabs" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <button
                type="button"
                className={`filter-tab ${options.format === 'png' || options.format === 'zip-png' ? 'active' : ''}`}
                onClick={() => update({ format: isZipImages ? 'zip-png' : 'png' })}
              >
                PNG (无损推荐)
              </button>
              <button
                type="button"
                className={`filter-tab ${options.format === 'jpg' || options.format === 'zip-jpg' ? 'active' : ''}`}
                onClick={() => update({ format: isZipImages ? 'zip-jpg' : 'jpg' })}
              >
                JPG (轻体积)
              </button>
            </div>
          </div>
        )}

        {/* Active Series / Batch Summary */}
        <div className="summary-box mono">
          {mode === 'single' ? (
            <>
              <div className="summary-row">
                <span>导出范围</span>
                <strong>
                  {isImageFormat
                    ? `单帧 #${activeState.currentFrame + 1}`
                    : `第 ${activeState.inFrame + 1}–${activeState.outFrame + 1} 帧 (${frameSpan}帧)`}
                </strong>
              </div>
              {isVideoOrGif && (
                <div className="summary-row">
                  <span>输出帧率 / 时长</span>
                  <strong>
                    {targetFps} fps · 约 {estDurationSec}s
                  </strong>
                </div>
              )}
              <div className="summary-row">
                <span>遮罩 / 裁剪</span>
                <strong style={{ color: hasMask || hasCrop ? '#86efac' : 'var(--text-secondary)' }}>
                  {hasMask || hasCrop
                    ? `${hasMask ? '边缘遮罩' : ''}${hasMask && hasCrop ? ' + ' : ''}${hasCrop ? '画幅裁剪' : ''}`
                    : '原始全画幅'}
                </strong>
              </div>
            </>
          ) : (
            <>
              <div className="summary-row">
                <span>已勾选序列</span>
                <strong>{checkedSeries.length} 段序列</strong>
              </div>
              <div className="summary-row">
                <span>各自裁剪与遮罩</span>
                <strong style={{ color: '#86efac' }}>自动保留每段设定</strong>
              </div>
            </>
          )}
        </div>

        {/* Speed & FPS Controls (MP4 / GIF) */}
        {(mode === 'batch' || isVideoOrGif) && (
          <div className="export-section">
            <span className="section-label">播放倍速与帧率</span>
            <select
              className="select-input"
              aria-label="导出播放倍速"
              value={options.useCustomFps ? 'custom' : String(options.speedMultiplier)}
              onChange={(e) => {
                if (e.target.value === 'custom') {
                  update({ useCustomFps: true, customFps: Math.round(activeSeries.nativeFps) });
                } else {
                  update({ useCustomFps: false, speedMultiplier: Number(e.target.value) });
                }
              }}
            >
              {SPEED_CHOICES.map((c) => (
                <option key={c.value} value={String(c.value)}>
                  {c.label}
                  {mode === 'single' ? ` (${Math.round(activeSeries.nativeFps * c.value * 10) / 10} fps)` : ''}
                </option>
              ))}
              <option value="custom">自定义固定 FPS…</option>
            </select>

            {options.useCustomFps && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="number"
                  className="num-input mono"
                  min={1}
                  max={60}
                  value={options.customFps}
                  style={{ width: 84 }}
                  onChange={(e) =>
                    update({ customFps: Math.max(1, Math.min(60, Number(e.target.value) || 15)) })
                  }
                />
                <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>帧/秒 (1–60 fps)</span>
              </div>
            )}
          </div>
        )}

        {/* MP4 Quality */}
        {((mode === 'single' && options.format === 'mp4') || (mode === 'batch' && batchFormat === 'mp4')) && (
          <div className="export-section">
            <span className="section-label">MP4 画质档位</span>
            <div className="filter-tabs" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
              {(
                [
                  { id: 'standard', label: '微信轻量' },
                  { id: 'high', label: '高清汇报' },
                  { id: 'presentation', label: '学术无损感' },
                ] as const
              ).map((q) => (
                <button
                  key={q.id}
                  type="button"
                  className={`filter-tab ${options.mp4Quality === q.id ? 'active' : ''}`}
                  onClick={() => update({ mp4Quality: q.id })}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* GIF Resolution & Size Controls */}
        {((mode === 'single' && options.format === 'gif') || (mode === 'batch' && batchFormat === 'gif')) && (
          <div className="export-section">
            <span className="section-label">GIF 尺寸与体积控制</span>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <select
                className="select-input"
                aria-label="GIF 最大宽度"
                value={String(options.gifMaxWidth)}
                onChange={(e) => update({ gifMaxWidth: Number(e.target.value) })}
              >
                <option value="384">宽 384px (极小)</option>
                <option value="512">宽 512px (推荐·锐利)</option>
                <option value="640">宽 640px (高清)</option>
                <option value="0">保持原始尺寸</option>
              </select>

              <select
                className="select-input"
                aria-label="GIF 灰阶精度"
                value={options.gifQuality}
                onChange={(e) => update({ gifQuality: e.target.value as ExportOptions['gifQuality'] })}
              >
                <option value="high">256级无损灰阶 (推荐)</option>
                <option value="balanced">128级锁定灰阶</option>
                <option value="compact">64级轻量灰阶</option>
              </select>
            </div>
          </div>
        )}

        {/* Optional Non-PHI Overlays */}
        <div className="export-section">
          <span className="section-label">画面角标（不含患者隐私）</span>

          <label className="toggle-row">
            <span>
              <span className="toggle-title">保留 C 臂投照角度</span>
              <span className="toggle-sub">
                {activeSeries.angle.label
                  ? `左下角显示 ${activeSeries.angle.label}`
                  : '若序列含 LAO/RAO 角度则自动显示'}
              </span>
            </span>
            <input
              id="chk-burn-angle"
              type="checkbox"
              checked={options.burnAngleOverlay}
              onChange={(e) => update({ burnAngleOverlay: e.target.checked })}
            />
          </label>

          <label className="toggle-row">
            <span>
              <span className="toggle-title">显示帧序号</span>
              <span className="toggle-sub">右下角显示当前帧 / 总帧数</span>
            </span>
            <input
              type="checkbox"
              checked={options.burnFrameCounter}
              onChange={(e) => update({ burnFrameCounter: e.target.checked })}
            />
          </label>
        </div>
      </div>

      {/* Footer Export Action */}
      <div className="export-footer">
        {progress.active && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div className="summary-row" style={{ fontSize: 11.5 }}>
              <span>{progress.detail || progress.label}</span>
              <span className="mono">
                {Math.min(100, Math.round((progress.current / Math.max(1, progress.total)) * 100))}%
              </span>
            </div>
            <div className="progress-track">
              <div
                className="progress-fill"
                style={{
                  width: `${Math.min(100, Math.round((progress.current / Math.max(1, progress.total)) * 100))}%`,
                }}
              />
            </div>
          </div>
        )}

        {mode === 'single' ? (
          <button
            type="button"
            id="btn-export-execute"
            className="btn btn-accent btn-lg"
            style={{ width: '100%' }}
            disabled={progress.active}
            onClick={onExportSingle}
          >
            <Download size={16} />
            <span>
              {progress.active
                ? '正在本地编码导出…'
                : options.format === 'mp4'
                ? '导出标准 H.264 MP4'
                : options.format === 'gif'
                ? '导出循环 GIF 动图'
                : options.format === 'png'
                ? '导出当前帧 PNG'
                : options.format === 'jpg'
                ? '导出当前帧 JPG'
                : '打包导出序列图片 ZIP'}
            </span>
          </button>
        ) : (
          <button
            type="button"
            id="btn-export-batch-execute"
            className="btn btn-accent btn-lg"
            style={{ width: '100%' }}
            disabled={progress.active || checkedSeries.length === 0}
            onClick={() => onExportBatch(batchFormat)}
          >
            <Layers size={16} />
            <span>
              {progress.active
                ? '正在批量编码…'
                : checkedSeries.length === 0
                ? '请先在左侧勾选至少 1 段序列'
                : `批量导出 ${checkedSeries.length} 段 ${batchFormat.toUpperCase()} (ZIP)`}
            </span>
          </button>
        )}

        <div className="compat-note">
          标准 H.264 (yuv420p) · 兼容 Mac Keynote / PowerPoint / 微信
        </div>
      </div>
    </aside>
  );
};
