import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FolderOpen,
  PanelRightClose,
  PanelRightOpen,
  PlayCircle,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { DicomViewport } from './components/DicomViewport';
import { ExportDrawer } from './components/ExportDrawer';
import { SeriesSidebar } from './components/SeriesSidebar';
import { TimelineDeck } from './components/TimelineDeck';
import { createTavrDemoStudy } from './core/demo/tavrDemo';
import { frameCache, generateSeriesThumbnail } from './core/dicom/cache';
import { extractFilesFromDataTransfer, parseDicomFiles } from './core/dicom/parser';
import {
  buildExportBaseName,
  exportBatchZip,
  exportFramesZip,
  exportGifBlob,
  exportMp4Blob,
  exportSingleImage,
  triggerBlobDownload,
} from './core/export/exporter';
import type {
  CropRect,
  DicomSeries,
  EdgeMask,
  ExportOptions,
  ExportProgress,
  ModalityGroup,
  SeriesViewState,
  WindowLevel,
} from './types/dicom';

const EMPTY_MASK: EdgeMask = { top: 0, bottom: 0, left: 0, right: 0 };

function createInitialViewState(series: DicomSeries): SeriesViewState {
  return {
    currentFrame: 0,
    inFrame: 0,
    outFrame: Math.max(0, series.frameCount - 1),
    wl: { ...series.defaultWL },
    crop: null,
    edgeMask: { ...EMPTY_MASK },
  };
}

export function App() {
  const [seriesList, setSeriesList] = useState<DicomSeries[]>([]);
  const [activeSeriesId, setActiveSeriesId] = useState<string | null>(null);
  const [viewStates, setViewStates] = useState<Record<string, SeriesViewState>>({});
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<'ALL' | ModalityGroup>('ALL');

  // Playback & UI toggles
  const [isPlaying, setIsPlaying] = useState(false);
  const [speedMultiplier, setSpeedMultiplier] = useState(1);
  const [showOverlay, setShowOverlay] = useState(true);
  const [showPhi, setShowPhi] = useState(false); // Strictly de-identified by default
  const [exportOpen, setExportOpen] = useState(true);
  const [exportMode, setExportMode] = useState<'single' | 'batch'>('single');

  const [exportOptions, setExportOptions] = useState<ExportOptions>({
    format: 'mp4',
    speedMultiplier: 1,
    useCustomFps: false,
    customFps: 15,
    burnAngleOverlay: false,
    burnFrameCounter: false,
    mp4Quality: 'high',
    gifMaxWidth: 480,
    gifQuality: 'balanced',
    jpgQuality: 0.92,
  });

  const [exportProgress, setExportProgress] = useState<ExportProgress>({
    active: false,
    label: '',
    current: 0,
    total: 1,
  });

  const [isDragging, setIsDragging] = useState(false);
  const [importingStatus, setImportingStatus] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; kind: 'info' | 'success' | 'error' } | null>(null);

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const dragCounterRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string, kind: 'info' | 'success' | 'error' = 'info') => {
    setToast({ msg, kind });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  const activeSeries = useMemo(
    () => seriesList.find((s) => s.id === activeSeriesId) ?? null,
    [seriesList, activeSeriesId]
  );

  const activeState = useMemo(() => {
    if (!activeSeries) return null;
    return viewStates[activeSeries.id] ?? createInitialViewState(activeSeries);
  }, [activeSeries, viewStates]);

  const checkedSeries = useMemo(
    () => seriesList.filter((s) => checkedIds.has(s.id)),
    [seriesList, checkedIds]
  );

  const updateSeriesState = useCallback(
    (seriesId: string, updater: (prev: SeriesViewState) => SeriesViewState) => {
      setViewStates((prev) => {
        const series = seriesList.find((s) => s.id === seriesId);
        if (!series) return prev;
        const current = prev[seriesId] ?? createInitialViewState(series);
        return { ...prev, [seriesId]: updater(current) };
      });
    },
    [seriesList]
  );

  // Lazily populate sidebar thumbnails whenever a new study is loaded
  const hydrateThumbnails = useCallback(async (list: DicomSeries[]) => {
    for (const s of list) {
      try {
        const url = await generateSeriesThumbnail(s);
        if (!url) continue;
        setSeriesList((prev) => prev.map((item) => (item.id === s.id ? { ...item, thumbnailUrl: url } : item)));
      } catch {
        // Non-fatal thumbnail error
      }
    }
  }, []);

  const loadStudySeries = useCallback(
    (newSeries: DicomSeries[], autoPlayFirst: boolean) => {
      frameCache.clear();
      const states: Record<string, SeriesViewState> = {};
      for (const s of newSeries) {
        states[s.id] = createInitialViewState(s);
      }
      setSeriesList(newSeries);
      setViewStates(states);
      setCheckedIds(new Set());
      setFilter('ALL');
      setSpeedMultiplier(1);
      setExportOptions((prev) => ({ ...prev, speedMultiplier: 1 }));
      const first = newSeries[0] ?? null;
      setActiveSeriesId(first ? first.id : null);
      setIsPlaying(Boolean(autoPlayFirst && first && first.frameCount > 1));
      void hydrateThumbnails(newSeries);
    },
    [hydrateThumbnails]
  );

  const handleLoadDemo = useCallback(() => {
    const demo = createTavrDemoStudy();
    loadStudySeries(demo, true);
    showToast('已加载内置 TAVR 演示病例（3 段 DSA 造影 + 1 段 12-bit CTA）', 'success');
  }, [loadStudySeries, showToast]);

  const handleIngestFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setIsPlaying(false);
      setImportingStatus(`正在本地扫描 ${files.length} 个文件…`);

      try {
        const { series, summary } = await parseDicomFiles(files, (scanned, total) => {
          setImportingStatus(`本地解析 DICOM：${scanned} / ${total}…`);
        });

        if (series.length === 0) {
          showToast(`未在所选 ${summary.totalFilesScanned} 个文件中找到有效 DICOM 影像`, 'error');
          return;
        }

        loadStudySeries(series, series[0].group === 'DSA' && series[0].frameCount > 1);
        const warnText = summary.warnings.length > 0 ? `（${summary.warnings.length} 项提示）` : '';
        showToast(
          `本地解析完成：共 ${series.length} 段序列，${summary.dicomFilesParsed} 个 DICOM 文件${warnText}`,
          'success'
        );
      } catch (err) {
        showToast(`文件解析失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
      } finally {
        setImportingStatus(null);
      }
    },
    [loadStudySeries, showToast]
  );

  // Sync speed between playback deck and export panel
  const handleSpeedChange = useCallback((sp: number) => {
    setSpeedMultiplier(sp);
    setExportOptions((prev) => ({ ...prev, useCustomFps: false, speedMultiplier: sp }));
  }, []);

  // Precision rAF Cine Playback Loop (respects In/Out trim loop)
  useEffect(() => {
    if (!isPlaying || !activeSeries || !activeState || activeSeries.frameCount <= 1) return;

    const targetFps = Math.max(1, activeSeries.nativeFps * speedMultiplier);
    const frameInterval = 1000 / targetFps;
    let rafId = 0;
    let lastTime = performance.now();
    let accum = 0;

    const tick = (now: number) => {
      const dt = now - lastTime;
      lastTime = now;
      accum += dt;

      if (accum >= frameInterval) {
        const steps = Math.max(1, Math.floor(accum / frameInterval));
        accum -= steps * frameInterval;

        setViewStates((prev) => {
          const cur = prev[activeSeries.id];
          if (!cur) return prev;
          const span = Math.max(1, cur.outFrame - cur.inFrame + 1);
          const rel = cur.currentFrame < cur.inFrame || cur.currentFrame > cur.outFrame
            ? 0
            : (cur.currentFrame - cur.inFrame + steps) % span;
          return {
            ...prev,
            [activeSeries.id]: {
              ...cur,
              currentFrame: cur.inFrame + rel,
            },
          };
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, activeSeries, speedMultiplier]);

  const handleStepFrame = useCallback(
    (delta: number) => {
      if (!activeSeries) return;
      setIsPlaying(false);
      updateSeriesState(activeSeries.id, (prev) => {
        const next = (prev.currentFrame + delta + activeSeries.frameCount) % activeSeries.frameCount;
        return { ...prev, currentFrame: next };
      });
    },
    [activeSeries, updateSeriesState]
  );

  // Global RadiAnt keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      if (!activeSeries || !activeState) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (activeSeries.frameCount > 1) setIsPlaying((v) => !v);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        handleStepFrame(1);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        handleStepFrame(-1);
      } else if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
        e.preventDefault();
        const visible = seriesList.filter((s) => (filter === 'ALL' ? true : s.group === filter));
        const idx = visible.findIndex((s) => s.id === activeSeries.id);
        if (idx !== -1 && visible.length > 1) {
          const nextIdx = (idx + (e.code === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length;
          setActiveSeriesId(visible[nextIdx].id);
        }
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        updateSeriesState(activeSeries.id, (prev) => ({
          ...prev,
          inFrame: Math.min(prev.currentFrame, prev.outFrame),
        }));
        showToast(`已设起点：第 ${activeState.currentFrame + 1} 帧`, 'info');
      } else if (e.key === 'o' || e.key === 'O') {
        e.preventDefault();
        updateSeriesState(activeSeries.id, (prev) => ({
          ...prev,
          outFrame: Math.max(prev.currentFrame, prev.inFrame),
        }));
        showToast(`已设终点：第 ${activeState.currentFrame + 1} 帧`, 'info');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSeries, activeState, filter, handleStepFrame, seriesList, showToast, updateSeriesState]);

  // Global drag-and-drop handlers
  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current += 1;
    setIsDragging(true);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  };
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };
  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDragging(false);
    const files = await extractFilesFromDataTransfer(e.dataTransfer);
    await handleIngestFiles(files);
  };

  // Apply privacy edge mask & crop across ALL loaded series (huge time saver for 30-run TAVR studies!)
  const handleApplyPrivacyToAll = useCallback(
    (mask: EdgeMask, crop: CropRect | null) => {
      setViewStates((prev) => {
        const next: Record<string, SeriesViewState> = {};
        for (const s of seriesList) {
          const cur = prev[s.id] ?? createInitialViewState(s);
          next[s.id] = {
            ...cur,
            edgeMask: { ...mask },
            crop: crop ? { ...crop } : null,
          };
        }
        return next;
      });
      showToast(`已将当前隐私遮罩/裁剪规则同步应用到全部 ${seriesList.length} 段序列`, 'success');
    },
    [seriesList, showToast]
  );

  // Quick single-frame PNG snapshot from timeline
  const handleQuickSnapshot = useCallback(async () => {
    if (!activeSeries || !activeState) return;
    try {
      const filename = await exportSingleImage(activeSeries, activeState, exportOptions, 'png');
      showToast(`已导出脱敏 PNG：${filename}`, 'success');
    } catch (err) {
      showToast(`截图导出失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
    }
  }, [activeSeries, activeState, exportOptions, showToast]);

  // Execute single-series export
  const handleExportSingle = useCallback(async () => {
    if (!activeSeries || !activeState) return;
    setIsPlaying(false);
    setExportProgress({ active: true, label: '准备导出…', current: 0, total: 1 });

    try {
      const { format } = exportOptions;
      if (format === 'png' || format === 'jpg') {
        const filename = await exportSingleImage(activeSeries, activeState, exportOptions, format);
        showToast(`导出完成：${filename}`, 'success');
      } else if (format === 'zip-png' || format === 'zip-jpg') {
        const imgFmt = format === 'zip-png' ? 'png' : 'jpg';
        const filename = await exportFramesZip(activeSeries, activeState, exportOptions, imgFmt, (cur, tot, detail) => {
          setExportProgress({ active: true, label: '打包图片序列', current: cur, total: tot, detail });
        });
        showToast(`图片包导出完成：${filename}`, 'success');
      } else if (format === 'mp4') {
        const { blob, ext, fallbackUsed } = await exportMp4Blob(
          activeSeries,
          activeState,
          exportOptions,
          (cur, tot, detail) => {
            setExportProgress({ active: true, label: '编码 MP4', current: cur, total: tot, detail });
          }
        );
        const filename = `${buildExportBaseName(activeSeries, activeState.inFrame, activeState.outFrame)}.${ext}`;
        triggerBlobDownload(blob, filename);
        showToast(
          fallbackUsed ? `已通过备用模式导出：${filename}` : `标准 H.264 MP4 导出完成：${filename}`,
          'success'
        );
      } else if (format === 'gif') {
        const blob = await exportGifBlob(activeSeries, activeState, exportOptions, (cur, tot, detail) => {
          setExportProgress({ active: true, label: '编码 GIF', current: cur, total: tot, detail });
        });
        const filename = `${buildExportBaseName(activeSeries, activeState.inFrame, activeState.outFrame)}.gif`;
        triggerBlobDownload(blob, filename);
        const kb = Math.round(blob.size / 1024);
        showToast(`GIF 动图导出完成：${filename} (${kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`})`, 'success');
      }
    } catch (err) {
      showToast(`导出失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
    } finally {
      setExportProgress({ active: false, label: '', current: 0, total: 1 });
    }
  }, [activeSeries, activeState, exportOptions, showToast]);

  // Execute batch ZIP export of checked series
  const handleExportBatch = useCallback(
    async (format: 'mp4' | 'gif') => {
      if (checkedSeries.length === 0) return;
      setIsPlaying(false);
      setExportProgress({ active: true, label: '批量导出中…', current: 0, total: checkedSeries.length * 100 });

      try {
        const items = checkedSeries.map((series) => ({
          series,
          state: viewStates[series.id] ?? createInitialViewState(series),
        }));
        const filename = await exportBatchZip(items, format, exportOptions, (cur, tot, detail) => {
          setExportProgress({ active: true, label: '批量导出', current: cur, total: tot, detail });
        });
        showToast(`已批量导出 ${checkedSeries.length} 段序列：${filename}`, 'success');
      } catch (err) {
        showToast(`批量导出失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
      } finally {
        setExportProgress({ active: false, label: '', current: 0, total: 1 });
      }
    },
    [checkedSeries, exportOptions, showToast, viewStates]
  );

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleCheckAll = () => {
    const filtered = seriesList.filter((s) => (filter === 'ALL' ? true : s.group === filter));
    const allChecked = filtered.length > 0 && filtered.every((s) => checkedIds.has(s.id));
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (allChecked) {
        for (const s of filtered) next.delete(s.id);
      } else {
        for (const s of filtered) next.add(s.id);
      }
      return next;
    });
  };

  const effectiveFps = activeSeries ? Math.round(activeSeries.nativeFps * speedMultiplier * 10) / 10 : 15;

  return (
    <div
      className="app-shell"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Hidden Folder & File Pickers */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void handleIngestFiles(files);
        }}
      />
      <input
        ref={filesInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void handleIngestFiles(files);
        }}
      />

      {/* Top Header Bar */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <div className="brand-mark">
              <Activity size={15} color="var(--accent)" />
            </div>
            <div className="brand-text">
              <h1 className="brand-title">RadiLite</h1>
              <span className="brand-sub">TAVR DICOM 轻量浏览与导出</span>
            </div>
          </div>

          <span className="local-badge" title="所有 DICOM 解析与 MP4/GIF 编码均在浏览器本地内存完成，绝不上传服务器">
            <span className="local-dot" />
            纯本机解析 · 零上传
          </span>

          <button
            type="button"
            id="btn-open-folder"
            className="btn"
            onClick={() => folderInputRef.current?.click()}
            title="选择包含多层子目录或 DICOMDIR 的患者文件夹"
          >
            <FolderOpen size={14} />
            <span>打开文件夹</span>
          </button>

          <button
            type="button"
            id="btn-open-files"
            className="btn btn-ghost"
            onClick={() => filesInputRef.current?.click()}
            title="选择一个或多个 DICOM 文件"
          >
            <FilePlus2 size={14} />
            <span>选文件</span>
          </button>

          <button
            type="button"
            id="btn-load-demo-top"
            className="btn btn-ghost"
            onClick={handleLoadDemo}
            title="加载内置 TAVR 演示病例（3 段 DSA 造影 + 1 段 CTA）"
          >
            <PlayCircle size={14} />
            <span>TAVR 演示</span>
          </button>
        </div>

        <div className="topbar-right">
          {activeSeries && (
            <>
              <button
                type="button"
                id="btn-toggle-overlay"
                className={`btn btn-ghost ${showOverlay ? '' : 'btn-active'}`}
                onClick={() => setShowOverlay((v) => !v)}
                title="显示或隐藏画面四角参数文字"
              >
                {showOverlay ? <Eye size={14} /> : <EyeOff size={14} />}
                <span>{showOverlay ? '隐藏角标' : '显示角标'}</span>
              </button>

              <button
                type="button"
                id="btn-toggle-phi"
                className={`btn ${showPhi ? 'btn-amber' : ''}`}
                onClick={() => setShowPhi((v) => !v)}
                title="切换是否在预览画面显示患者姓名/ID（导出时始终严格脱敏）"
              >
                {showPhi ? <ShieldAlert size={14} /> : <ShieldCheck size={14} color="var(--safe)" />}
                <span>{showPhi ? '患者信息已显示' : '脱敏浏览中'}</span>
              </button>

              <button
                type="button"
                id="btn-toggle-export"
                className={`btn ${exportOpen ? 'btn-active' : 'btn-accent'}`}
                onClick={() => setExportOpen((v) => !v)}
              >
                {exportOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
                <span>{exportOpen ? '收起导出' : '导出 MP4 / GIF'}</span>
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      {seriesList.length === 0 || !activeSeries || !activeState ? (
        <main className="welcome-stage">
          <div className="welcome-card">
            <div className="welcome-icon">
              <Upload size={24} />
            </div>
            <h2>拖入 TAVR 患者文件夹或 DICOM 文件</h2>
            <p>
              直接将医院光盘 / PACS 导出的整包文件夹拖进窗口，自动识别多层目录中的
              <strong> DSA 多帧动态造影 </strong>与<strong> CTA 切片序列</strong>，快速脱敏剪辑并导出标准 H.264 MP4、GIF 或图片。
            </p>

            <div className="welcome-actions">
              <button
                type="button"
                id="btn-welcome-folder"
                className="btn btn-accent btn-lg"
                onClick={() => folderInputRef.current?.click()}
              >
                <FolderOpen size={16} />
                <span>选择 DICOM 文件夹</span>
              </button>

              <button
                type="button"
                id="btn-welcome-demo"
                className="btn btn-lg"
                onClick={handleLoadDemo}
              >
                <PlayCircle size={16} color="var(--accent)" />
                <span>加载内置 TAVR 演示病例</span>
              </button>
            </div>

            <div className="welcome-specs">
              <div className="spec-item">
                <strong>临床编码兼容</strong>
                <span>支持未压缩、JPEG Baseline、JPEG Lossless（血管机常用）与 RLE</span>
              </div>
              <div className="spec-item">
                <strong>严格隐私脱敏</strong>
                <span>零上传本地运算，支持一键遮挡烧录在像素边缘的姓名水印</span>
              </div>
              <div className="spec-item">
                <strong>MacBook 汇报友好</strong>
                <span>标准 H.264 MP4 兼容 Keynote / PowerPoint / 微信，支持慢放与批量导出</span>
              </div>
            </div>
          </div>
        </main>
      ) : (
        <main className="workspace-body">
          <SeriesSidebar
            seriesList={seriesList}
            activeSeriesId={activeSeriesId}
            checkedIds={checkedIds}
            viewStates={viewStates}
            filter={filter}
            onFilterChange={setFilter}
            onSelectSeries={(id) => {
              setActiveSeriesId(id);
            }}
            onToggleCheck={toggleCheck}
            onToggleCheckAll={toggleCheckAll}
            onOpenBatchExport={() => {
              setExportMode('batch');
              setExportOpen(true);
            }}
          />

          <section className="center-column" aria-label="影像阅片与剪辑区">
            <DicomViewport
              series={activeSeries}
              currentFrame={activeState.currentFrame}
              inFrame={activeState.inFrame}
              outFrame={activeState.outFrame}
              effectiveFps={effectiveFps}
              wl={activeState.wl}
              crop={activeState.crop}
              edgeMask={activeState.edgeMask}
              showOverlay={showOverlay}
              showPhi={showPhi}
              onStepFrame={handleStepFrame}
              onUpdateWL={(wl: WindowLevel) =>
                updateSeriesState(activeSeries.id, (prev) => ({ ...prev, wl }))
              }
              onResetWL={() =>
                updateSeriesState(activeSeries.id, (prev) => ({
                  ...prev,
                  wl: { ...activeSeries.defaultWL },
                }))
              }
              onUpdateCrop={(crop) =>
                updateSeriesState(activeSeries.id, (prev) => ({ ...prev, crop }))
              }
              onUpdateEdgeMask={(edgeMask) =>
                updateSeriesState(activeSeries.id, (prev) => ({ ...prev, edgeMask }))
              }
              onApplyPrivacyToAll={handleApplyPrivacyToAll}
            />

            <TimelineDeck
              frameCount={activeSeries.frameCount}
              currentFrame={activeState.currentFrame}
              inFrame={activeState.inFrame}
              outFrame={activeState.outFrame}
              isPlaying={isPlaying}
              nativeFps={activeSeries.nativeFps}
              speedMultiplier={speedMultiplier}
              onSeek={(frame) => {
                setIsPlaying(false);
                updateSeriesState(activeSeries.id, (prev) => ({ ...prev, currentFrame: frame }));
              }}
              onSetInFrame={(inFrame) =>
                updateSeriesState(activeSeries.id, (prev) => ({ ...prev, inFrame }))
              }
              onSetOutFrame={(outFrame) =>
                updateSeriesState(activeSeries.id, (prev) => ({ ...prev, outFrame }))
              }
              onResetTrim={() =>
                updateSeriesState(activeSeries.id, (prev) => ({
                  ...prev,
                  inFrame: 0,
                  outFrame: Math.max(0, activeSeries.frameCount - 1),
                }))
              }
              onTogglePlay={() => setIsPlaying((v) => !v)}
              onStep={handleStepFrame}
              onSpeedChange={handleSpeedChange}
              onQuickSnapshot={handleQuickSnapshot}
            />
          </section>

          {exportOpen && (
            <ExportDrawer
              mode={exportMode}
              onModeChange={setExportMode}
              activeSeries={activeSeries}
              activeState={activeState}
              checkedSeries={checkedSeries}
              options={exportOptions}
              onOptionsChange={setExportOptions}
              progress={exportProgress}
              onExportSingle={handleExportSingle}
              onExportBatch={handleExportBatch}
              onClose={() => setExportOpen(false)}
            />
          )}
        </main>
      )}

      {/* Drag & Drop Full-Screen Overlay */}
      {isDragging && (
        <div className="drop-overlay">
          <div className="drop-overlay-box">
            <Download size={32} color="var(--accent)" />
            <strong style={{ fontSize: 16 }}>松开以本地加载 DICOM 文件夹</strong>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              所有影像仅在本机浏览器内存解析，不会上传至任何服务器
            </span>
          </div>
        </div>
      )}

      {/* Importing Progress Pill */}
      {importingStatus && (
        <div className="toast" role="status">
          <span>{importingStatus}</span>
        </div>
      )}

      {/* Toast Notification */}
      {toast && !importingStatus && (
        <div className={`toast ${toast.kind}`} role="status">
          <span>{toast.msg}</span>
        </div>
      )}
    </div>
  );
}

export default App;
