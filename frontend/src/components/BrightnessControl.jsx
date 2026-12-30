import { Moon, SunMedium } from 'lucide-react';
import { SHADE_LABELS, useTheme } from '../context/ThemeContext';
import './BrightnessControl.css';

/*
 * Theme slider at the bottom of the sidebar, styled like a stepped "effort"
 * slider: a thin rail with one stop per shade, filled up to the current one,
 * a round handle, and the shade's name on the right. Lightest on the left
 * (SHADES is lightest first), darkest on the right.
 *
 * The visuals are drawn by hand; an invisible native range input sits on top
 * of them, so dragging, clicking a stop, the arrow keys and screen readers
 * all work without any custom event handling.
 */
const BrightnessControl = () => {
  const { level, setLevel } = useTheme();
  const max = SHADE_LABELS.length - 1;
  const label = SHADE_LABELS[level];
  const pct = (level / max) * 100;

  return (
    <div className="theme-slider">
      <div className="theme-slider-head">
        <span className="theme-slider-title">Theme</span>
        <span className="theme-slider-value">{label}</span>
      </div>
      <div className="theme-slider-row">
        <SunMedium aria-hidden="true" />
        <div className="theme-track">
          <div className="theme-track-inner">
            <div className="theme-rail" />
            <div className="theme-fill" style={{ width: `${pct}%` }} />
            {SHADE_LABELS.map((name, i) => (
              <span
                key={name}
                className={`theme-stop${i <= level ? ' on' : ''}`}
                style={{ left: `${(i / max) * 100}%` }}
              />
            ))}
            <span className="theme-thumb" style={{ left: `${pct}%` }} />
          </div>
          <input
            type="range"
            min={0}
            max={max}
            step={1}
            value={level}
            onChange={(e) => setLevel(Number(e.target.value))}
            aria-label="Theme brightness"
            aria-valuetext={label}
            title={`Theme: ${label}`}
          />
        </div>
        <Moon aria-hidden="true" />
      </div>
    </div>
  );
};

export default BrightnessControl;
