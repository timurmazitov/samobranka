/**
 * The interface theme: model, persistence and the localStorage mirror.
 *
 * The setting is one of three modes — `'system' | 'light' | 'dark'` — stored
 * under the `theme` key in `preferences.json` through
 * `@tauri-apps/plugin-store` (the same file the interface language and the
 * recording-notification preference use, readable from the Rust side). The
 * file is the source of truth; a missing or unreadable value means `system`.
 *
 * In parallel the value is mirrored to `localStorage`: the blocking script
 * `public/theme-init.js` reads the mirror and applies the theme before first
 * paint (the CSP forbids inline scripts, so the mirror cannot be applied
 * inline), and the provider starts from the same value so React stays in step
 * with the already-painted document. On every change both are written; on
 * start the mirror applies first and the provider then reconciles from the
 * store.
 *
 * The store is loaded lazily: this module is imported from the client only,
 * but the import stays dynamic so nothing touches Tauri during the
 * static-export prerender.
 */

export type AppTheme = 'system' | 'light' | 'dark';

/** The mode after `system` is resolved against the OS setting. */
export type ResolvedTheme = 'light' | 'dark';

const STORE_FILE = 'preferences.json';
const SETTING_KEY = 'theme';

/**
 * The localStorage key of the theme mirror. `public/theme-init.js` reads the
 * same literal before first paint; `tests/lib/theme.test.ts` pins it.
 */
export const THEME_MIRROR_KEY = 'theme';

export function isAppTheme(value: unknown): value is AppTheme {
  return value === 'system' || value === 'light' || value === 'dark';
}

/**
 * Maps a stored value onto a theme mode: a missing or unreadable value
 * (hand-edited file, older version, failed read) falls back to `system`
 * instead of erroring.
 */
export function normalizeTheme(value: unknown): AppTheme {
  return isAppTheme(value) ? value : 'system';
}

/** Resolves a mode against the OS dark-mode flag. */
export function resolveThemeMode(theme: AppTheme, systemDark: boolean): ResolvedTheme {
  if (theme === 'system') return systemDark ? 'dark' : 'light';
  return theme;
}

async function openStore() {
  const { Store } = await import('@tauri-apps/plugin-store');
  return Store.load(STORE_FILE);
}

/** The stored theme, or `null` when none is stored (or the read failed). */
export async function loadTheme(): Promise<AppTheme | null> {
  try {
    const store = await openStore();
    const stored = await store.get<unknown>(SETTING_KEY);
    return isAppTheme(stored) ? stored : null;
  } catch (error) {
    console.error('Failed to load theme preference:', error);
    return null;
  }
}

export async function saveTheme(theme: AppTheme): Promise<void> {
  const store = await openStore();
  await store.set(SETTING_KEY, theme);
  await store.save();
}

/**
 * Applies the theme mode to the native window chrome (title bar, frame) —
 * dark-theme ticket 02. `'light'`/`'dark'` pin the chrome; `'system'` passes
 * `null` so the OS drives it directly, live OS changes included, with no
 * further frontend calls. The Rust twin (`src-tauri/src/theme.rs`) covers
 * startup; this helper covers runtime switches.
 *
 * The Tauri import is dynamic and guarded on the injected internals (same
 * pattern as `app-window-title.ts`) so the statically exported browser build
 * never touches Tauri APIs. A failure is logged, never thrown: the interface
 * theme is already applied and a chrome mismatch must not break the switch.
 */
export async function applyNativeTheme(theme: AppTheme): Promise<void> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setTheme(theme === 'system' ? null : theme);
  } catch (error) {
    console.error('Failed to set native window theme:', error);
  }
}

/**
 * The mirrored theme, read synchronously so the provider's first client
 * render matches what `public/theme-init.js` already applied. `null` when
 * the mirror is missing, unreadable or not a valid mode.
 */
export function readThemeMirror(): AppTheme | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.localStorage.getItem(THEME_MIRROR_KEY);
    return isAppTheme(stored) ? stored : null;
  } catch {
    return null;
  }
}

/**
 * Writes the mirror. Best-effort: a full or unavailable `localStorage` only
 * means the next start cannot apply the theme before the store responds.
 */
export function writeThemeMirror(theme: AppTheme): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_MIRROR_KEY, theme);
  } catch {
    // The mirror is an optimization; the store write is the durable one.
  }
}
