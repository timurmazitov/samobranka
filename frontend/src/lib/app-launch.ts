/**
 * Where the app-launch preferences are persisted (app launch settings
 * ticket 02).
 *
 * `preferences.json` through `@tauri-apps/plugin-store`, the same file the
 * theme and interface language live in. The frontend is the file's only
 * writer (one-writer invariant from `theme.ts`): this bridge writes
 * `show_window_on_start` and `compute_mode` with `set()` + `save()`; Rust
 * (`src-tauri/src/startup.rs`) only reads them — the former in early
 * initialization, the latter through the shared compute-mode reader used
 * by transcription, diarization and BuiltInAI summary.
 *
 * The store is loaded lazily: this module is imported from the client only,
 * but the import stays dynamic so nothing touches Tauri during the static
 * export prerender.
 *
 * The key names are pinned against the Rust reader by
 * `tests/lib/app-launch-parity.test.ts`; keep them single-quoted `const`s.
 */

const STORE_FILE = 'preferences.json';
const SHOW_WINDOW_KEY = 'show_window_on_start';
const COMPUTE_MODE_KEY = 'compute_mode';

/** The compute mode («режим вычислений») tokens the store accepts verbatim. */
export type ComputeMode = 'auto' | 'vulkan' | 'cpu';

async function openStore() {
  const { Store } = await import('@tauri-apps/plugin-store');
  return Store.load(STORE_FILE);
}

/**
 * The stored «Показывать окно при запуске» choice. Defaults to `true`
 * (show the window — the long-standing behavior) for an absent key, a
 * non-boolean value, or an unreadable store, mirroring the Rust resolver in
 * `startup.rs` so the UI never disagrees with what the next start will do.
 */
export async function loadShowWindowOnStart(): Promise<boolean> {
  try {
    const store = await openStore();
    const stored = await store.get<unknown>(SHOW_WINDOW_KEY);
    return typeof stored === 'boolean' ? stored : true;
  } catch (error) {
    console.error('Failed to load show-window-on-start preference:', error);
    return true;
  }
}

/** Persists the choice; failures propagate so the UI can revert and toast. */
export async function saveShowWindowOnStart(value: boolean): Promise<void> {
  const store = await openStore();
  await store.set(SHOW_WINDOW_KEY, value);
  await store.save();
}

/**
 * The stored «режим вычислений» (UI title «Аппаратное ускорение»).
 * Defaults to `'auto'` (the engine picks the best device) for an absent
 * key, a string that is not one of the exact tokens, a non-string value,
 * or an unreadable store — mirroring the Rust resolver in `startup.rs`
 * (`stored_compute_mode`), which is deliberately exact-token, not the
 * transcript column's lenient parse. Ticket 04 made this key the source
 * of truth; the old `transcribeBackend` transcript-config value is simply
 * ignored (no migration).
 */
export async function loadComputeMode(): Promise<ComputeMode> {
  try {
    const store = await openStore();
    const stored = await store.get<unknown>(COMPUTE_MODE_KEY);
    return stored === 'auto' || stored === 'vulkan' || stored === 'cpu'
      ? stored
      : 'auto';
  } catch (error) {
    console.error('Failed to load compute-mode preference:', error);
    return 'auto';
  }
}

/** Persists the mode; failures propagate so the UI can revert and toast. */
export async function saveComputeMode(mode: ComputeMode): Promise<void> {
  const store = await openStore();
  await store.set(COMPUTE_MODE_KEY, mode);
  await store.save();
}
