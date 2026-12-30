import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Download, Maximize2, X } from 'lucide-react';
import { CHART_TYPE_LABELS, Chart, convertChartConfig } from '../lib/charts';
import './ChartCard.css';

/*
 * One dashboard chart. Owns the Chart.js instance lifecycle: built on mount
 * and rebuilt whenever the resolved config changes identity (the dashboard
 * memoizes the specs against the filtered rows, theme and unit, so a rebuild
 * happens on those and not on every render). Destroy-and-recreate is cheap
 * at this data volume and keeps the builders in lib/charts.js pure.
 *
 * Carried over from the prototype: switch a chart's type, download it as a
 * PNG, and expand it to a full-screen view. The type choice is reported
 * upward so the dashboard can persist it as part of the shared layout.
 */

const TYPE_OPTIONS = ['bar', 'horizontalBar', 'line', 'area', 'doughnut', 'pie', 'radar', 'polarArea'];

const ChartCard = ({ spec, chartType, onChangeType, canEdit, ctx }) => {
  const canvasRef = useRef(null);
  const modalCanvasRef = useRef(null);
  const menuRef = useRef(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const activeType = chartType || spec.type;
  // The spec's own config when the type is untouched, a converted one
  // otherwise -- same labels, same numbers, different presentation.
  const config = useMemo(
    () => (activeType === spec.type ? spec.config : convertChartConfig(spec, activeType, ctx)),
    [spec, activeType, ctx],
  );

  useEffect(() => {
    if (!canvasRef.current) return undefined;
    const chart = new Chart(canvasRef.current, config);
    return () => chart.destroy();
  }, [config]);

  useEffect(() => {
    if (!expanded || !modalCanvasRef.current) return undefined;
    // The expanded copy draws larger labels, hence `expanded: true` rather
    // than reusing the card's config untouched.
    const big = {
      ...config,
      options: {
        ...config.options,
        plugins: {
          ...config.options.plugins,
          customChartDataLabels: { ...config.options.plugins?.customChartDataLabels, expanded: true },
        },
      },
    };
    const chart = new Chart(modalCanvasRef.current, big);
    return () => chart.destroy();
  }, [expanded, config]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDocClick = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false); };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  useEffect(() => {
    if (!expanded) return undefined;
    const onEsc = (e) => { if (e.key === 'Escape') setExpanded(false); };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [expanded]);

  const downloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png', 1.0);
    a.download = `${spec.title.replace(/[^A-Za-z0-9]+/g, '_')}.png`;
    a.click();
  };

  return (
    <div className={`chart-card${spec.wide ? ' chart-card-wide' : ''}`}>
      <div className="chart-card-head">
        <div className="chart-card-titles">
          <div className="chart-card-title-row">
            <h2 className="chart-title">{spec.title}</h2>
          </div>
          {spec.subtitle && <p className="chart-subtitle">{spec.subtitle}</p>}
        </div>

        <div className="chart-card-actions">
          {canEdit && (
            <div className="chart-type-picker" ref={menuRef}>
              <button
                type="button"
                className="btn-icon"
                title={`Chart type: ${CHART_TYPE_LABELS[activeType] || activeType}`}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <ChevronDown />
              </button>
              {menuOpen && (
                <div className="chart-type-menu">
                  {TYPE_OPTIONS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={t === activeType ? 'active' : ''}
                      onClick={() => { onChangeType(spec.id, t); setMenuOpen(false); }}
                    >
                      {CHART_TYPE_LABELS[t]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button type="button" className="btn-icon" title="Download as PNG" onClick={downloadPng}>
            <Download />
          </button>
          <button type="button" className="btn-icon" title="Expand" onClick={() => setExpanded(true)}>
            <Maximize2 />
          </button>
        </div>
      </div>

      <div className="chart-canvas-wrap">
        <canvas ref={canvasRef} />
      </div>

      {/* Portalled to <body>: the card's backdrop-filter (light theme) makes
          it the containing block for position:fixed descendants, which would
          shrink the overlay to the card and let neighbouring cards paint over it. */}
      {expanded && createPortal(
        <div className="chart-modal-overlay" role="dialog" aria-modal="true" onMouseDown={() => setExpanded(false)}>
          <div className="chart-modal" onMouseDown={(e) => e.stopPropagation()}>
            <button type="button" className="chart-modal-close btn-icon" onClick={() => setExpanded(false)} title="Close (Esc)">
              <X />
            </button>
            <div className="chart-modal-head">
              <h2>{spec.title}</h2>
              {spec.subtitle && <p>{spec.subtitle}</p>}
            </div>
            <div className="chart-modal-canvas">
              <canvas ref={modalCanvasRef} />
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
};

export default ChartCard;
