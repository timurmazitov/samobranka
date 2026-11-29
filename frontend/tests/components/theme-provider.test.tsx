import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

/**
 * The theme seam (spec «Решения по тестированию»): everything branching in the
 * theme feature passes through `ThemeProvider`/`useTheme` — the three-mode
 * resolution, the localStorage mirror, the `matchMedia` subscription and the
 * reconciliation from `preferences.json`. The pure resolve helpers are pinned
 * directly in `tests/lib/theme.test.ts`; the Tauri store I/O is mocked at the
 * bridge boundary (`src/lib/theme.ts`), never `@tauri-apps/plugin-store`
 * itself.
 *
 * Modeled on `language-emit.test.tsx`: the provider is driven through its
 * public context API, bun's cross-file `mock.module` leak is repaired in
 * `afterAll`, and the browser pieces the provider touches (`document`,
 * `window.localStorage`, `window.matchMedia`) are stubbed on `globalThis`.
 */

const originalTheme = { ...await import('../../src/lib/theme') };
const originalWindowApi = { ...await import('@tauri-apps/api/window') };
afterAll(() => {
  mock.module('../../src/lib/theme', () => originalTheme);
  mock.module('@tauri-apps/api/window', () => originalWindowApi);
  delete (globalThis as Record<string, unknown>).window;
  delete (globalThis as Record<string, unknown>).document;
});

// --- Browser stubs ---------------------------------------------------------

/** The `.dark` classes the provider toggles on `<html>`. */
const classes = new Set<string>();
const style: Record<string, string> = {};

/** The localStorage mirror contents. */
const mirror = new Map<string, string>();

/** The OS dark-mode flag and the listeners the provider registered. */
let systemDark = false;
const mediaListeners = new Set<(event: { matches: boolean }) => void>();
let mediaSubscriptions = 0;
let mediaUnsubscriptions = 0;

function emitSystemThemeChange(matches: boolean) {
  systemDark = matches;
  for (const listener of [...mediaListeners]) listener({ matches });
}

(globalThis as Record<string, unknown>).document = {
  documentElement: {
    classList: {
      toggle: (name: string, force?: boolean) => {
        const on = force ?? !classes.has(name);
        if (on) classes.add(name);
        else classes.delete(name);
        return on;
      },
      contains: (name: string) => classes.has(name),
    },
    style,
  },
};
(globalThis as Record<string, unknown>).window = {
  localStorage: {
    getItem: (key: string) => (mirror.has(key) ? mirror.get(key)! : null),
    setItem: (key: string, value: string) => void mirror.set(key, value),
    removeItem: (key: string) => void mirror.delete(key),
  },
  matchMedia: (query: string) => ({
    matches: systemDark,
    media: query,
    addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => {
      mediaSubscriptions++;
      mediaListeners.add(listener);
    },
    removeEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => {
      mediaUnsubscriptions++;
      mediaListeners.delete(listener);
    },
  }),
};

// --- The mocked store boundary ---------------------------------------------

/** What `preferences.json` holds; anything not a valid mode reads as absent. */
let storedTheme: unknown = null;
const savedToStore: string[] = [];
let storeSaveFails = false;

mock.module('../../src/lib/theme', () => ({
  ...originalTheme,
  loadTheme: async () =>
    originalTheme.isAppTheme(storedTheme) ? storedTheme : null,
  saveTheme: async (theme: 'system' | 'light' | 'dark') => {
    if (storeSaveFails) throw new Error('store unavailable');
    savedToStore.push(theme);
  },
}));

// --- The mocked native window boundary (ticket 02) ---------------------------

/**
 * The provider's `applyNativeTheme` (passed through unmocked above) reaches
 * `@tauri-apps/api/window` only when `__TAURI_INTERNALS__` flags the window
 * stub as running under Tauri; the spy pins the mode -> chrome mapping.
 */
const setNativeTheme = mock(async (_theme: 'light' | 'dark' | null) => {});
mock.module('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ setTheme: setNativeTheme }),
}));

/** Flags the window stub as running under Tauri for one test. */
function markTauri() {
  ((globalThis as Record<string, unknown>).window as Record<string, unknown>)
    .__TAURI_INTERNALS__ = {};
}

const { ThemeProvider, useTheme } = await import('../../src/contexts/ThemeContext');

type ThemeApi = ReturnType<typeof useTheme>;
let themeRef: ThemeApi | undefined;
/** Every theme the probe rendered, in order — pins mirror-first/store-second. */
let renderedThemes: string[] = [];
/** Every resolved theme the probe rendered — pins frame-level resolution. */
let renderedResolved: string[] = [];
let renderer: ReactTestRenderer | undefined;

function ThemeProbe(): null {
  const api = useTheme();
  themeRef = api;
  renderedThemes.push(api.theme);
  renderedResolved.push(api.resolvedTheme);
  return null;
}

async function renderProvider() {
  await act(async () => {
    renderer = create(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );
  });
}

afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  themeRef = undefined;
  renderedThemes = [];
  renderedResolved = [];
  storedTheme = null;
  savedToStore.length = 0;
  storeSaveFails = false;
  systemDark = false;
  mediaListeners.clear();
  mediaSubscriptions = 0;
  mediaUnsubscriptions = 0;
  classes.clear();
  mirror.clear();
  for (const key of Object.keys(style)) delete style[key];
  delete ((globalThis as Record<string, unknown>).window as Record<string, unknown>)
    .__TAURI_INTERNALS__;
  setNativeTheme.mockClear();
});

// --- Mode resolution and application ----------------------------------------

test('the stored dark theme applies the dark class and a dark color-scheme', async () => {
  storedTheme = 'dark';
  await renderProvider();

  expect(themeRef!.theme).toBe('dark');
  expect(themeRef!.resolvedTheme).toBe('dark');
  expect(classes.has('dark')).toBe(true);
  expect(style.colorScheme).toBe('dark');
});

test('the stored light theme applies no dark class and a light color-scheme', async () => {
  storedTheme = 'light';
  systemDark = true; // an explicit light choice wins over a dark OS
  await renderProvider();

  expect(themeRef!.theme).toBe('light');
  expect(themeRef!.resolvedTheme).toBe('light');
  expect(classes.has('dark')).toBe(false);
  expect(style.colorScheme).toBe('light');
});

test('system mode resolves to the dark OS setting', async () => {
  storedTheme = 'system';
  systemDark = true;
  await renderProvider();

  expect(themeRef!.theme).toBe('system');
  expect(themeRef!.resolvedTheme).toBe('dark');
  expect(classes.has('dark')).toBe(true);
  expect(style.colorScheme).toBe('dark');
});

test('system mode resolves to a light OS setting', async () => {
  storedTheme = 'system';
  systemDark = false;
  await renderProvider();

  expect(themeRef!.resolvedTheme).toBe('light');
  expect(classes.has('dark')).toBe(false);
  expect(style.colorScheme).toBe('light');
});

test('a missing stored value falls back to system', async () => {
  storedTheme = null;
  systemDark = true;
  await renderProvider();

  expect(themeRef!.theme).toBe('system');
  expect(themeRef!.resolvedTheme).toBe('dark');
});

test('a corrupt stored value falls back to system', async () => {
  storedTheme = 'neon'; // a hand-edited preferences.json
  systemDark = false;
  await renderProvider();

  expect(themeRef!.theme).toBe('system');
  expect(themeRef!.resolvedTheme).toBe('light');
});

// --- Switching the theme -----------------------------------------------------

test('switching the theme applies immediately and persists to store and mirror', async () => {
  storedTheme = 'light';
  await renderProvider();
  expect(classes.has('dark')).toBe(false);

  await act(async () => {
    await themeRef!.setTheme('dark');
  });

  expect(themeRef!.theme).toBe('dark');
  expect(themeRef!.resolvedTheme).toBe('dark');
  expect(classes.has('dark')).toBe(true);
  expect(style.colorScheme).toBe('dark');
  expect(savedToStore).toEqual(['dark']);
  expect(mirror.get('theme')).toBe('dark');
});

test('a failed store save still applies the theme and keeps the mirror', async () => {
  // The switch itself already happened; a failed write only means the choice
  // might not survive a restart (same trade as the language setting).
  storedTheme = 'light';
  storeSaveFails = true;
  const originalError = console.error;
  console.error = () => {};
  try {
    await renderProvider();
    await act(async () => {
      await themeRef!.setTheme('dark');
    });
  } finally {
    console.error = originalError;
  }

  expect(themeRef!.theme).toBe('dark');
  expect(classes.has('dark')).toBe(true);
  expect(savedToStore).toEqual([]);
  expect(mirror.get('theme')).toBe('dark');
});

test('switching to system resolves against a fresh OS read, not a stale flag', async () => {
  storedTheme = 'light';
  systemDark = false;
  await renderProvider();

  // The OS flips to dark while an explicit light theme is active: outside
  // system mode no matchMedia subscription lives, so the provider's flag
  // goes stale. (No listeners to notify — this only moves the stub's flag.)
  systemDark = true;

  renderedResolved.length = 0;
  await act(async () => {
    await themeRef!.setTheme('system');
  });

  expect(themeRef!.theme).toBe('system');
  expect(themeRef!.resolvedTheme).toBe('dark');
  // Not a single rendered frame may resolve the switch against the stale
  // light flag — that frame is the flicker this pins against.
  expect(renderedResolved).not.toContain('light');
});

// --- Following the OS theme in system mode -----------------------------------

test('system mode applies a live OS theme change without a restart', async () => {
  storedTheme = 'system';
  systemDark = false;
  await renderProvider();
  expect(themeRef!.resolvedTheme).toBe('light');
  expect(classes.has('dark')).toBe(false);

  await act(async () => {
    emitSystemThemeChange(true);
  });

  expect(themeRef!.resolvedTheme).toBe('dark');
  expect(classes.has('dark')).toBe(true);
  expect(style.colorScheme).toBe('dark');

  await act(async () => {
    emitSystemThemeChange(false);
  });

  expect(themeRef!.resolvedTheme).toBe('light');
  expect(classes.has('dark')).toBe(false);
  expect(style.colorScheme).toBe('light');
});

test('leaving system mode unsubscribes from OS theme changes', async () => {
  storedTheme = 'system';
  systemDark = false;
  await renderProvider();
  expect(mediaSubscriptions).toBe(1);

  await act(async () => {
    await themeRef!.setTheme('light');
  });
  expect(mediaUnsubscriptions).toBe(1);
  expect(mediaListeners.size).toBe(0);

  // An explicit light choice ignores later OS changes.
  await act(async () => {
    emitSystemThemeChange(true);
  });
  expect(themeRef!.resolvedTheme).toBe('light');
  expect(classes.has('dark')).toBe(false);
});

test('unmounting in system mode unsubscribes from OS theme changes', async () => {
  storedTheme = 'system';
  await renderProvider();
  expect(mediaSubscriptions).toBe(1);
  expect(mediaListeners.size).toBe(1);

  await act(async () => renderer!.unmount());
  renderer = undefined;

  expect(mediaUnsubscriptions).toBe(1);
  expect(mediaListeners.size).toBe(0);
});

// --- Start-up reconciliation: the mirror applies first, the store decides ----

test('on start the mirror applies first and the store reconciles over it', async () => {
  mirror.set('theme', 'light'); // what the blocking script applied pre-paint
  storedTheme = 'dark';
  await renderProvider();

  // The first render followed the mirror; the reconciled state follows the
  // store, and the mirror is rewritten for the next start.
  expect(renderedThemes[0]).toBe('light');
  expect(themeRef!.theme).toBe('dark');
  expect(themeRef!.ready).toBe(true);
  expect(classes.has('dark')).toBe(true);
  expect(mirror.get('theme')).toBe('dark');
});

test('a missing store value reconciles the mirror back to system', async () => {
  mirror.set('theme', 'dark'); // e.g. the store write failed last session
  storedTheme = null;
  systemDark = false;
  await renderProvider();

  expect(themeRef!.theme).toBe('system');
  expect(themeRef!.resolvedTheme).toBe('light');
  expect(classes.has('dark')).toBe(false);
  expect(mirror.get('theme')).toBe('system');
});

// --- Native window chrome (ticket 02) ----------------------------------------

test('under Tauri a theme switch also updates the native window theme', async () => {
  storedTheme = 'light';
  markTauri();
  await renderProvider();
  // Reconciliation echoes the stored mode to the chrome first.
  expect(setNativeTheme.mock.calls).toEqual([['light']]);

  await act(async () => {
    await themeRef!.setTheme('dark');
  });
  expect(setNativeTheme).toHaveBeenLastCalledWith('dark');

  // `system` passes null so the OS drives the chrome directly (spec
  // решение 6) — live OS changes then need no frontend call at all.
  await act(async () => {
    await themeRef!.setTheme('system');
  });
  expect(setNativeTheme).toHaveBeenLastCalledWith(null);
  expect(setNativeTheme.mock.calls).toEqual([['light'], ['dark'], [null]]);
});

test('reconciliation applies the stored theme to the native chrome', async () => {
  mirror.set('theme', 'light'); // what the blocking script applied pre-paint
  storedTheme = 'dark';
  markTauri();
  await renderProvider();

  // Only the reconciled (authoritative) value reaches the chrome: the mirror
  // bridges the first webview paint, but the native side already applied the
  // store value at startup (Rust `apply_startup_theme`), so echoing the
  // mirror would be a flicker, not information.
  expect(setNativeTheme.mock.calls).toEqual([['dark']]);
});

test('in system mode a live OS change does not re-call the native API', async () => {
  storedTheme = 'system';
  systemDark = false;
  markTauri();
  await renderProvider();
  expect(setNativeTheme.mock.calls).toEqual([[null]]); // reconcile: system -> null

  await act(async () => {
    emitSystemThemeChange(true);
  });

  // The chrome already follows the OS (null); only the webview re-resolved.
  expect(themeRef!.resolvedTheme).toBe('dark');
  expect(classes.has('dark')).toBe(true);
  expect(setNativeTheme.mock.calls).toEqual([[null]]);
});

test('outside Tauri the native window theme is never touched', async () => {
  storedTheme = 'dark';
  await renderProvider(); // reconcile runs without __TAURI_INTERNALS__
  await act(async () => {
    await themeRef!.setTheme('light');
  });

  expect(themeRef!.theme).toBe('light'); // the switch itself still happened
  expect(setNativeTheme).not.toHaveBeenCalled();
});
