import { useEffect, useRef, useState } from 'react';
import * as Icons from 'lucide-react';
import './KpiCard.css';

/*
 * One KPI tile, with the drill-down popover the prototype had: the headline
 * figure answers "how much", and the breakdown answers "where from" without
 * navigating away from the dashboard.
 *
 * The popover opens on click rather than hover. A hover popover over a grid
 * of six tiles fires constantly while the pointer crosses the row, and it
 * cannot be read on a touch screen.
 */

/** lucide-react exports PascalCase names; the builders use kebab-case ids. */
function iconFor(name) {
  if (!name) return Icons.Activity;
  const pascal = name.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  return Icons[pascal] || Icons.Activity;
}

const KpiCard = ({ card }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const Icon = iconFor(card.icon);
  const hasBreakdown = Boolean(card.breakdown?.items?.length);

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onEsc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  return (
    <div className={`kpi-card${hasBreakdown ? ' clickable' : ''}${open ? ' open' : ''}`} ref={ref}>
      <button
        type="button"
        className="kpi-main"
        onClick={() => hasBreakdown && setOpen((v) => !v)}
        disabled={!hasBreakdown}
        aria-expanded={hasBreakdown ? open : undefined}
      >
        <div className="kpi-head">
          <span className="kpi-label">{card.label}</span>
          <span className="kpi-icon"><Icon /></span>
        </div>
        <div className={`kpi-value${card.trend === 'positive' ? ' positive' : ''}`} title={card.value}>{card.value}</div>
        {card.sub && <div className="kpi-sub">{card.sub}</div>}
        {hasBreakdown && <span className="kpi-hint">{open ? 'Hide breakdown' : 'View breakdown'}</span>}
      </button>

      {hasBreakdown && open && (
        <div className="kpi-popover">
          <div className="kpi-popover-head">
            <span className="kpi-popover-title">{card.breakdown.title}</span>
            {card.breakdown.badge && <span className="badge">{card.breakdown.badge}</span>}
          </div>
          <div className="kpi-popover-list">
            {card.breakdown.items.map((item, i) => (
              <div className="kpi-item" key={`${item.label}-${i}`}>
                <div className="kpi-item-top">
                  <span className="kpi-item-label" title={item.label}>{item.label}</span>
                  <span className="kpi-item-value mono">{item.value}</span>
                </div>
                <div className="kpi-item-bar">
                  <span style={{ width: item.barWidth, background: item.color }} />
                </div>
                {item.percent && <span className="kpi-item-pct">{item.percent}</span>}
              </div>
            ))}
          </div>
          {card.breakdown.footer && <div className="kpi-popover-foot">{card.breakdown.footer}</div>}
        </div>
      )}
    </div>
  );
};

export default KpiCard;
