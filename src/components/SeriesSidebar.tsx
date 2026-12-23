import React from 'react';
import { CheckSquare, Download, Film, Layers, Square } from 'lucide-react';
import type { DicomSeries, ModalityGroup, SeriesViewState } from '../types/dicom';

interface SeriesSidebarProps {
  seriesList: DicomSeries[];
  activeSeriesId: string | null;
  checkedIds: Set<string>;
  viewStates: Record<string, SeriesViewState>;
  filter: 'ALL' | ModalityGroup;
  onFilterChange: (filter: 'ALL' | ModalityGroup) => void;
  onSelectSeries: (id: string) => void;
  onToggleCheck: (id: string) => void;
  onToggleCheckAll: () => void;
  onOpenBatchExport: () => void;
}

export const SeriesSidebar: React.FC<SeriesSidebarProps> = ({
  seriesList,
  activeSeriesId,
  checkedIds,
  viewStates,
  filter,
  onFilterChange,
  onSelectSeries,
  onToggleCheck,
  onToggleCheckAll,
  onOpenBatchExport,
}) => {
  const dsaCount = seriesList.filter((s) => s.group === 'DSA').length;
  const ctaCount = seriesList.filter((s) => s.group === 'CTA').length;

  const filtered = seriesList.filter((s) => (filter === 'ALL' ? true : s.group === filter));
  const allFilteredChecked = filtered.length > 0 && filtered.every((s) => checkedIds.has(s.id));

  return (
    <aside className="sidebar" aria-label="影像序列列表">
      <div className="sidebar-header">
        <div className="filter-tabs" role="tablist" aria-label="模态筛选">
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'ALL'}
            className={`filter-tab ${filter === 'ALL' ? 'active' : ''}`}
            onClick={() => onFilterChange('ALL')}
          >
            全部 ({seriesList.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'DSA'}
            className={`filter-tab ${filter === 'DSA' ? 'active' : ''}`}
            onClick={() => onFilterChange('DSA')}
          >
            DSA ({dsaCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'CTA'}
            className={`filter-tab ${filter === 'CTA' ? 'active' : ''}`}
            onClick={() => onFilterChange('CTA')}
          >
            CTA ({ctaCount})
          </button>
        </div>

        <div className="batch-bar">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onToggleCheckAll}
            disabled={filtered.length === 0}
            title="全选或取消勾选当前列表"
          >
            {allFilteredChecked ? <CheckSquare size={13} /> : <Square size={13} />}
            <span>{checkedIds.size > 0 ? `已选 ${checkedIds.size} 段` : '多选批量导出'}</span>
          </button>

          {checkedIds.size > 0 && (
            <button
              type="button"
              id="btn-sidebar-batch-export"
              className="btn btn-active btn-sm"
              onClick={onOpenBatchExport}
            >
              <Download size={12} />
              <span>批量导出</span>
            </button>
          )}
        </div>
      </div>

      <div className="series-list">
        {filtered.length === 0 ? (
          <div style={{ padding: '24px 12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
            当前分类暂无影像序列
          </div>
        ) : (
          filtered.map((s) => {
            const isSelected = s.id === activeSeriesId;
            const isChecked = checkedIds.has(s.id);
            const state = viewStates[s.id];
            const isTrimmed = state && (state.inFrame > 0 || state.outFrame < s.frameCount - 1);

            return (
              <div
                key={s.id}
                role="button"
                tabIndex={0}
                className={`series-card ${isSelected ? 'selected' : ''}`}
                onClick={() => onSelectSeries(s.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectSeries(s.id);
                  }
                }}
              >
                <div
                  className="series-check-wrap"
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                >
                  <input
                    type="checkbox"
                    className="series-check"
                    checked={isChecked}
                    aria-label={`勾选序列 ${s.seriesDescription}`}
                    onChange={() => onToggleCheck(s.id)}
                  />
                </div>

                <div className="series-thumb">
                  {s.thumbnailUrl ? (
                    <img src={s.thumbnailUrl} alt={s.seriesDescription} />
                  ) : s.group === 'CTA' ? (
                    <Layers size={18} color="#475569" />
                  ) : (
                    <Film size={18} color="#475569" />
                  )}
                  <span className={`series-mod-tag ${s.group === 'CTA' ? 'cta' : ''}`}>{s.group}</span>
                </div>

                <div className="series-info">
                  <div className="series-title" title={s.seriesDescription}>
                    #{s.seriesNumber} {s.seriesDescription}
                  </div>

                  {s.angle.label ? (
                    <div className="series-angle-chip mono">{s.angle.label}</div>
                  ) : (
                    <div className="series-meta-row mono" style={{ color: 'var(--text-muted)' }}>
                      <span>
                        {s.columns}×{s.rows}
                        {s.sliceThickness ? ` · ${s.sliceThickness}mm` : ''}
                      </span>
                    </div>
                  )}

                  <div className="series-meta-row mono">
                    <span>
                      {s.frameCount}帧 · {s.nativeFps}fps
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      {isTrimmed && (
                        <span className="series-trim-dot" title="已裁剪导出区间">
                          [{state.inFrame + 1}-{state.outFrame + 1}]
                        </span>
                      )}
                      {s.acquisitionTime && <span>{s.acquisitionTime}</span>}
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
