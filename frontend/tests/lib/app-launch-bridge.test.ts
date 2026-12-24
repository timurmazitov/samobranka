/**
 * App launch settings ticket 02: the launch-preferences bridge.
 *
 * The bridge is the single writer of `show_window_on_start` in
 * `preferences.json` (one-writer invariant: Rust only reads). These tests
 * pin its observable contract at the module boundary — load defaults to
 * `true` for absent/garbage/unreadable stores, save writes the boolean and
 * flushes with `save()` (autoSave is off; without it the value would not
 * survive a restart). The store plugin is mocked at the plugin boundary;
 * the component suite mocks THIS module instead.
 */
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';

const originalStorePlugin = { ...(await import('@tauri-apps/plugin-store')) };
afterAll(() => {
  mock.module('@tauri-apps/plugin-store', () => originalStorePlugin);
});

interface StoreRecord {
  data: Map<string, unknown>;
  saves: number;
  sets: Array<[string, unknown]>;
}
let storeRecord: StoreRecord;
let loadThrows = false;

function installStorePlugin() {
  storeRecord = { data: new Map(), saves: 0, sets: [] };
  mock.module('@tauri-apps/plugin-store', () => ({
    ...originalStorePlugin,
    Store: {
      load: async () => {
        if (loadThrows) throw new Error('store file unreadable');
        const record = storeRecord;
        return {
          get: async <T>(key: string) => record.data.get(key) as T | undefined,
          set: async (key: string, value: unknown) => {
            record.sets.push([key, value]);
            record.data.set(key, value);
          },
          save: async () => {
            record.saves += 1;
          },
        };
      },
    },
  }));
}

installStorePlugin();

// Cache-busting import (variable specifier, same pattern as the
// application-card suite) so the bridge resolves the store plugin through
// THIS file's mock.
const bridgePath = '../../src/lib/app-launch?v=launch-02';
const bridge: typeof import('../../src/lib/app-launch') = await import(bridgePath);

beforeEach(() => {
  installStorePlugin();
  loadThrows = false;
});

test('the stored key is written and flushed on save', async () => {
  await bridge.saveShowWindowOnStart(false);

  expect(storeRecord.sets).toEqual([['show_window_on_start', false]]);
  // `save()` must run: autoSave is off, so without the flush the choice
  // would be lost on the next start (Rust reads the file, not the memory).
  expect(storeRecord.saves).toBe(1);

  await bridge.saveShowWindowOnStart(true);
  expect(storeRecord.sets.at(-1)).toEqual(['show_window_on_start', true]);
});

test('load reports the stored choice', async () => {
  storeRecord.data.set('show_window_on_start', false);
  expect(await bridge.loadShowWindowOnStart()).toBe(false);

  storeRecord.data.set('show_window_on_start', true);
  expect(await bridge.loadShowWindowOnStart()).toBe(true);
});

test('load defaults to showing the window for absent or garbage values', async () => {
  // Absent key — factory default, matching the Rust resolver.
  expect(await bridge.loadShowWindowOnStart()).toBe(true);

  // Non-boolean garbage from a hand-edited file also falls back to `true`,
  // so the UI never disagrees with what Rust will apply on next start.
  for (const garbage of ['false', 0, null, { on: false }]) {
    storeRecord.data.set('show_window_on_start', garbage);
    expect(await bridge.loadShowWindowOnStart()).toBe(true);
  }
});

test('load falls back to showing the window when the store is unreadable', async () => {
  loadThrows = true;
  expect(await bridge.loadShowWindowOnStart()).toBe(true);
});

// ---- compute mode («режим вычислений»), app launch settings ticket 04 -----

test('the compute-mode key is written and flushed on save', async () => {
  await bridge.saveComputeMode('vulkan');

  expect(storeRecord.sets).toEqual([['compute_mode', 'vulkan']]);
  // `save()` must run: autoSave is off, so without the flush Rust would
  // read the stale file on the next start.
  expect(storeRecord.saves).toBe(1);

  await bridge.saveComputeMode('auto');
  expect(storeRecord.sets.at(-1)).toEqual(['compute_mode', 'auto']);
});

test('load reports the stored compute mode', async () => {
  for (const mode of ['auto', 'vulkan', 'cpu'] as const) {
    storeRecord.data.set('compute_mode', mode);
    expect(await bridge.loadComputeMode()).toBe(mode);
  }
});

test('load defaults compute mode to auto for absent or garbage values', async () => {
  // Absent key — factory default, matching the Rust resolver.
  expect(await bridge.loadComputeMode()).toBe('auto');

  // Non-exact strings and non-strings from a hand-edited file fall back to
  // 'auto', so the UI never disagrees with what Rust will apply: the store
  // contract is the exact tokens, not the transcript column's lenient parse.
  for (const garbage of ['Vulkan', ' auto', 42, null, { mode: 'vulkan' }]) {
    storeRecord.data.set('compute_mode', garbage);
    expect(await bridge.loadComputeMode()).toBe('auto');
  }
});

test('load falls back to auto when the store is unreadable', async () => {
  loadThrows = true;
  expect(await bridge.loadComputeMode()).toBe('auto');
});
