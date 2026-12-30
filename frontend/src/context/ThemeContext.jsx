import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

/*
 * Dark/light theme plus a brightness step within it, written to
 * <html data-theme> and <html data-shade> so every rule in index.css
 * follows them. Dark is the default here (the reverse of the reference app),
 * because the MIS dashboard it replaces was an obsidian console and its
 * readers are used to it.
 *
 * An explicit choice is remembered; with no choice stored the OS setting
 * decides, and keeps deciding if the OS setting changes mid-session.
 */

const ThemeContext = createContext(null);
const STORAGE_KEY = 'neo_mis_theme';

// Brightness steps, lightest first. Each maps onto the light or dark theme;
// data-shade only swaps the background tokens (index.css) within it.
export const SHADES = ['very-bright', 'bright', 'dim', 'dark', 'extra-dark'];
export const SHADE_LABELS = ['Very bright', 'Bright', 'Dim', 'Dark', 'Extra dark'];
const LIGHT = SHADES.indexOf('bright');
const DARK = SHADES.indexOf('extra-dark');

function preferredLevel() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (SHADES.includes(stored)) return SHADES.indexOf(stored);
    // Values saved by the old light/dark toggle.
    if (stored === 'light') return LIGHT;
    if (stored === 'dark') return DARK;
  } catch { /* storage unavailable -- fall through to the OS setting */ }
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? LIGHT : DARK;
}

export function ThemeProvider({ children }) {
  const [level, setLevelState] = useState(preferredLevel);
  const shade = SHADES[level];
  const theme = level >= SHADES.indexOf('dim') ? 'dark' : 'light';

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-shade', shade);
  }, [theme, shade]);

  // Follow the OS only while the user has not made a choice of their own.
  useEffect(() => {
    let stored = null;
    try { stored = localStorage.getItem(STORAGE_KEY); } catch { stored = null; }
    if (stored) return undefined;

    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e) => setLevelState(e.matches ? LIGHT : DARK);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const setLevel = useCallback((next) => {
    setLevelState(next);
    try { localStorage.setItem(STORAGE_KEY, SHADES[next]); } catch { /* non-fatal */ }
  }, []);

  const value = useMemo(
    () => ({ theme, shade, level, isDark: theme === 'dark', setLevel }),
    [theme, shade, level, setLevel],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside a ThemeProvider');
  return ctx;
}
