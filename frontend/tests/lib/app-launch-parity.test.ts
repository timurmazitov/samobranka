import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * Rust and the frontend must never disagree on the `preferences.json` store
 * file or the launch-preference key names (app launch settings ticket 02,
 * spec: «имена ключей — общие константы, извлекаемые тестом-паритетом»).
 * The frontend bridge is the only writer of `show_window_on_start`; the Rust
 * reader in `startup.rs` reads it in early initialization — a silent rename
 * on either side would deaden the hidden start on the next launch. Same
 * technique as `app-language-parity.test.ts`: both literals are parsed out
 * of their sources, so neither side can quietly drift.
 */

const RUST_SOURCE = new URL('../../src-tauri/src/startup.rs', import.meta.url);
const BRIDGE_SOURCE = new URL('../../src/lib/app-launch.ts', import.meta.url);

const rust = readFileSync(RUST_SOURCE, 'utf8');
const bridge = readFileSync(BRIDGE_SOURCE, 'utf8');

/** Extracts a `pub const NAME: &str = "…";` literal from the Rust source. */
function rustConst(name: string, source: string = rust): string {
  const match = new RegExp(`pub const ${name}: &str =\\s*"([^"]*)"`).exec(source);
  if (!match) {
    throw new Error(`No string constant ${name} in ${source === rust ? RUST_SOURCE.pathname : 'source'}`);
  }
  return match[1];
}

/** Extracts a `const NAME = '…';` literal from a frontend source. */
function tsConst(name: string, source: string): string {
  const match = new RegExp(`(?:export )?const ${name} =\\s*'([^']*)'`).exec(source);
  if (!match) {
    throw new Error(`No string constant ${name}`);
  }
  return match[1];
}

test('the store file and the show-window key match the frontend bridge', () => {
  // Rust reads `preferences.json` / `show_window_on_start` directly; a rename
  // on the writer side would silently restore the visible start.
  expect(rustConst('PREFERENCES_STORE_FILE')).toBe(tsConst('STORE_FILE', bridge));
  expect(rustConst('SHOW_WINDOW_ON_START_KEY')).toBe(tsConst('SHOW_WINDOW_KEY', bridge));
  // The literals themselves are pinned, so a symmetric rename on BOTH sides
  // still fails here (the store file is shared with theme/app_language).
  expect(tsConst('STORE_FILE', bridge)).toBe('preferences.json');
  expect(tsConst('SHOW_WINDOW_KEY', bridge)).toBe('show_window_on_start');
});

test('the compute-mode key matches the frontend bridge', () => {
  // App launch settings ticket 04: Rust's shared compute-mode reader resolves
  // `compute_mode` from `preferences.json`; the frontend bridge is the only
  // writer. A silent rename on either side would pin the engines to 'auto'.
  expect(rustConst('COMPUTE_MODE_KEY')).toBe(tsConst('COMPUTE_MODE_KEY', bridge));
  // The literal itself is pinned, so a symmetric rename on BOTH sides still
  // fails here.
  expect(tsConst('COMPUTE_MODE_KEY', bridge)).toBe('compute_mode');
});
