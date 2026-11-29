'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import {
  applyNativeTheme,
  loadTheme,
  normalizeTheme,
  readThemeMirror,
  resolveThemeMode,
  saveTheme,
  writeThemeMirror,
  type AppTheme,
  type ResolvedTheme,
} from '@/lib/theme';

interface ThemeContextValue {
  /** The stored mode, including `system`. */
  theme: AppTheme;
  /** The mode after `system` is resolved against the OS setting. */
  resolvedTheme: ResolvedTheme;
  /** False until the stored preference has been reconciled after mount. */
  ready: boolean;
  setTheme: (theme: AppTheme) => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

/** The OS dark-mode flag as the webview reports it, or false when unavailable. */
function getSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(SYSTEM_DARK_QUERY).matches;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  // The initial state comes from the localStorage mirror: the blocking script
  // (`public/theme-init.js`) already applied it to the document before first
  // paint, so starting from the same value keeps React in step with what is
  // on screen. During the static prerender there is no window and the mirror
  // reads as absent — `system`, resolved light, is the deterministic default.
  const [theme, setThemeState] = useState<AppTheme>(() => readThemeMirror() ?? 'system');
  const [systemDark, setSystemDark] = useState<boolean>(() => getSystemDark());
  const [ready, setReady] = useState(false);

  // Reconcile from `preferences.json` after mount: the mirror only bridges
  // the prerender, the store is the source of truth. A missing or unreadable
  // stored value means `system`; the mirror is rewritten to the reconciled
  // value so the next start applies the same theme before the store responds.
  useEffect(() => {
    let cancelled = false;

    const reconcile = async () => {
      const next = normalizeTheme(await loadTheme());
      if (cancelled) return;
      setThemeState(next);
      writeThemeMirror(next);
      setReady(true);
      // The native chrome follows the reconciled (authoritative) value
      // (ticket 02). The Rust startup path already applied the same store
      // value, so in the common case this is an idempotent echo; only the
      // reconciled value may reach the chrome — the mirror bridges just the
      // webview's first paint. Never throws; runs after the gate so a slow
      // IPC cannot hold the app back.
      await applyNativeTheme(next);
    };

    reconcile();

    return () => {
      cancelled = true;
    };
  }, []);

  // In `system` mode follow the OS theme live: read the current flag and
  // subscribe to its changes. Leaving `system` (or unmounting) unsubscribes —
  // an explicit light/dark choice has no use for OS change events.
  useEffect(() => {
    if (theme !== 'system') return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const media = window.matchMedia(SYSTEM_DARK_QUERY);
    setSystemDark(media.matches);
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [theme]);

  const resolvedTheme = resolveThemeMode(theme, systemDark);

  // Apply the resolved theme to the document: the `.dark` class switches the
  // token block in `globals.css` (Tailwind `darkMode: ['class']`), and
  // `color-scheme` makes native controls and scrollbars follow the theme.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.classList.toggle('dark', resolvedTheme === 'dark');
    root.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);

  const setTheme = useCallback(async (next: AppTheme) => {
    // Apply first: the switch is instant, persistence follows. Both the
    // mirror and the store are written on every change; a failed store write
    // must not break the switch (same trade as the language setting).
    setThemeState(next);
    if (next === 'system') {
      // Re-read the OS flag in the same batch: `systemDark` goes stale while
      // an explicit theme is active (the matchMedia subscription only lives
      // in system mode), so resolving the switch against it would paint one
      // frame of the wrong theme before the effect above catches up.
      setSystemDark(getSystemDark());
    }
    writeThemeMirror(next);
    // The native chrome (title bar, frame) switches with the interface
    // (ticket 02); the helper guards on Tauri and never throws.
    await applyNativeTheme(next);
    try {
      await saveTheme(next);
    } catch (error) {
      console.error('Failed to save theme preference:', error);
    }
  }, []);

  const value = useMemo(
    () => ({ theme, resolvedTheme, ready, setTheme }),
    [theme, resolvedTheme, ready, setTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}

/**
 * Renders its children once the stored theme has been reconciled.
 *
 * The blocking script has already applied the mirrored theme to the document,
 * so holding the app back here cannot flash the wrong theme — the gate only
 * keeps interactive content from rendering against a not-yet-authoritative
 * theme state. Modeled on `AppLanguageGate`.
 */
export function ThemeGate({ children }: { children: ReactNode }) {
  const { ready } = useTheme();
  if (!ready) {
    return <div className="min-h-screen w-full" aria-busy="true" />;
  }
  return <>{children}</>;
}
