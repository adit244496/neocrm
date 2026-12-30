import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import './MultiSelect.css';

/*
 * The Project / Plant filter dropdowns from the prototype: a checkbox list
 * with All and Clear, summarised on the button as "3 Plants" so the top bar
 * says what is being filtered without being opened.
 *
 * Selecting nothing means "everything", not "nothing". That is the only
 * reading that makes sense for a filter that starts empty, and it matches
 * how the backend and lib/filters.js treat an empty list.
 */
const MultiSelect = ({ icon: Icon, label, options, selected, onChange, disabled }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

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

  const toggle = (value) => {
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]);
  };

  const summary = selected.length === 0
    ? `All ${label}s`
    : (selected.length === 1 ? selected[0] : `${selected.length} ${label}s`);

  return (
    <div className="multiselect" ref={ref}>
      <button
        type="button"
        className={`multiselect-btn${selected.length ? ' filtered' : ''}`}
        onClick={() => setOpen((v) => !v)}
        disabled={disabled || options.length === 0}
        title={selected.length ? selected.join(', ') : `Filter by ${label}`}
      >
        {Icon && <Icon />}
        <span>{summary}</span>
        <ChevronDown className="chev" />
      </button>

      {open && (
        <div className="multiselect-popover">
          <div className="multiselect-head">
            <span>Select {label}s</span>
            <div className="multiselect-head-actions">
              <button type="button" onClick={() => onChange([...options])}>All</button>
              <button type="button" onClick={() => onChange([])}>Clear</button>
            </div>
          </div>
          <div className="multiselect-list">
            {options.map((opt) => (
              <label key={opt} className="multiselect-option">
                <input type="checkbox" checked={selected.includes(opt)} onChange={() => toggle(opt)} />
                <span>{opt}</span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default MultiSelect;
