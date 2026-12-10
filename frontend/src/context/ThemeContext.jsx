import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';

const ThemeContext = createContext();

const MODES = ['system', 'light', 'dark'];

function systemPrefersDark() {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

/**
 * Theme: 'system' | 'light' | 'dark' (same three choices as the Android app's Me tab).
 * `isDarkMode` / `toggleTheme` keep working for existing callers.
 */
export function ThemeProvider({ children }) {
  const [themeMode, setThemeModeState] = useState(() => {
    try {
      const saved = localStorage.getItem('theme');
      if (MODES.includes(saved)) return saved;
    } catch {
      /* ignore */
    }
    // Default to dark mode for new users
    return 'dark';
  });
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const fn = () => setSystemDark(mq.matches);
    mq.addEventListener?.('change', fn);
    return () => mq.removeEventListener?.('change', fn);
  }, []);

  const isDarkMode = themeMode === 'dark' || (themeMode === 'system' && systemDark);

  useEffect(() => {
    try {
      localStorage.setItem('theme', themeMode);
    } catch {
      /* ignore */
    }
  }, [themeMode]);

  useEffect(() => {
    // Apply dark class to document
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [isDarkMode]);

  const setThemeMode = useCallback((mode) => {
    if (MODES.includes(mode)) setThemeModeState(mode);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeModeState(isDarkMode ? 'light' : 'dark');
  }, [isDarkMode]);

  const value = useMemo(
    () => ({ isDarkMode, toggleTheme, themeMode, setThemeMode }),
    [isDarkMode, toggleTheme, themeMode, setThemeMode]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
