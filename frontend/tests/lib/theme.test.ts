import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

import {
  applyNativeTheme,
  isAppTheme,
  normalizeTheme,
  readThemeMirror,
  resolveThemeMode,
  writeThemeMirror,
  THEME_MIRROR_KEY,
} from '../../src/lib/theme';

// The native-chrome bridge calls `@tauri-apps/api/window` (a system boundary)
// dynamically; mock it here and restore in `afterAll` — bun's `mock.module`
// leaks across files in one process (same discipline as
// `language-emit.test.tsx`).
const originalWindowApi = { ...await import('@tauri-apps/api/window') };
const setNativeTheme = mock(async (_theme: 'light' | 'dark' | null) => {});
mock.module('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ setTheme: setNativeTheme }),
}));
afterAll(() => {
  mock.module('@tauri-apps/api/window', () => originalWindowApi);
});

/**
 * The pure half of the theme seam (spec «Решения по тестированию»: чистые
 * хелперы резолва покрываются тем же семейством тестов, что и провайдер).
 *
 * `resolveThemeMode` is the three-mode resolution; `normalizeTheme` is the
 * missing/corrupt-value fallback; the mirror helpers are the localStorage
 * read/write the blocking script (`public/theme-init.js`) and the provider
 * share. The Tauri store I/O (`loadTheme`/`saveTheme`) is exercised through
 * the provider tests with the bridge mocked at that boundary.
 */

describe('resolveThemeMode', () => {
  test('light and dark resolve to themselves regardless of the OS', () => {
    expect(resolveThemeMode('light', true)).toBe('light');
    expect(resolveThemeMode('light', false)).toBe('light');
    expect(resolveThemeMode('dark', true)).toBe('dark');
    expect(resolveThemeMode('dark', false)).toBe('dark');
  });

  test('system follows the OS dark-mode flag', () => {
    expect(resolveThemeMode('system', true)).toBe('dark');
    expect(resolveThemeMode('system', false)).toBe('light');
  });
});

describe('normalizeTheme', () => {
  test('valid values pass through', () => {
    expect(normalizeTheme('system')).toBe('system');
    expect(normalizeTheme('light')).toBe('light');
    expect(normalizeTheme('dark')).toBe('dark');
  });

  test('missing or corrupt values fall back to system', () => {
    expect(normalizeTheme(null)).toBe('system');
    expect(normalizeTheme(undefined)).toBe('system');
    expect(normalizeTheme('')).toBe('system');
    expect(normalizeTheme('BLUE')).toBe('system');
    expect(normalizeTheme('Dark')).toBe('system');
    expect(normalizeTheme(42)).toBe('system');
    expect(normalizeTheme({ theme: 'dark' })).toBe('system');
  });
});

describe('isAppTheme', () => {
  test('accepts exactly the three modes', () => {
    expect(isAppTheme('system')).toBe(true);
    expect(isAppTheme('light')).toBe(true);
    expect(isAppTheme('dark')).toBe(true);
    expect(isAppTheme('auto')).toBe(false);
    expect(isAppTheme(null)).toBe(false);
  });
});

describe('the localStorage mirror', () => {
  const store = new Map<string, string>();

  function stubWindow() {
    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    };
  }

  afterEach(() => {
    store.clear();
    delete (globalThis as Record<string, unknown>).window;
  });

  test('a written value reads back', () => {
    stubWindow();
    writeThemeMirror('dark');
    expect(store.get(THEME_MIRROR_KEY)).toBe('dark');
    expect(readThemeMirror()).toBe('dark');
  });

  test('a missing mirror reads as null', () => {
    stubWindow();
    expect(readThemeMirror()).toBeNull();
  });

  test('a corrupt mirror reads as null', () => {
    stubWindow();
    store.set(THEME_MIRROR_KEY, 'not-a-theme');
    expect(readThemeMirror()).toBeNull();
  });

  test('without a window (static prerender) reads are null and writes are dropped', () => {
    expect(readThemeMirror()).toBeNull();
    expect(() => writeThemeMirror('dark')).not.toThrow();
    expect(store.size).toBe(0);
  });
});

describe('applyNativeTheme', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).window;
    setNativeTheme.mockClear();
  });

  test('under Tauri the mode maps onto the native window theme', async () => {
    (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };

    await applyNativeTheme('dark');
    await applyNativeTheme('light');
    // `system` passes null so the OS drives the chrome directly (spec
    // решение 6) — live OS changes then need no frontend call at all.
    await applyNativeTheme('system');

    expect(setNativeTheme.mock.calls).toEqual([['dark'], ['light'], [null]]);
  });

  test('outside Tauri the window API stays untouched', async () => {
    // A browser window without the injected Tauri internals…
    (globalThis as Record<string, unknown>).window = {};
    await applyNativeTheme('dark');
    // …and the static prerender with no window at all: neither may import
    // the Tauri API, and neither may throw.
    delete (globalThis as Record<string, unknown>).window;
    await applyNativeTheme('dark');

    expect(setNativeTheme).not.toHaveBeenCalled();
  });

  test('a failing window API is logged, never thrown', async () => {
    // The interface theme is already applied when the chrome call happens; a
    // broken native call must not break the switch (same trade as the window
    // title helper).
    (globalThis as Record<string, unknown>).window = { __TAURI_INTERNALS__: {} };
    setNativeTheme.mockRejectedValueOnce(new Error('window API unavailable'));
    const originalError = console.error;
    const errors: unknown[] = [];
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };

    try {
      await applyNativeTheme('dark'); // must resolve anyway
    } finally {
      console.error = originalError;
    }

    expect(errors.length).toBe(1);
  });
});
