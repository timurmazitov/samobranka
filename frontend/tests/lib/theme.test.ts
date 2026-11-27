import { afterEach, describe, expect, test } from 'bun:test';

import {
  isAppTheme,
  normalizeTheme,
  readThemeMirror,
  resolveThemeMode,
  writeThemeMirror,
  THEME_MIRROR_KEY,
} from '../../src/lib/theme';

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
