/**
 * Where the app-launch preferences are persisted (app launch settings
 * ticket 02).
 *
 * `preferences.json` through `@tauri-apps/plugin-store`, the same file the
 * theme and interface language live in. The frontend is the file's only
 * writer (one-writer invariant from `theme.ts`): this bridge writes
 * `show_window_on_start` with `set()` + `save()`; Rust
 * (`src-tauri/src/startup.rs`) only reads it, once, in early initialization.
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
