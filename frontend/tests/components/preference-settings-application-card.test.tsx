/**
 * App launch settings tickets 01/02: the «Приложение» card on the General tab.
 *
 * The card sits directly after the interface-language selector; its first row
 * is the «Запускать при старте системы» switch. The switch reads the real OS
 * registration through the Tauri commands on every open, applies toggles
 * immediately (no Save button), and on registration failure shows a warning
 * toast and reverts. Mocking follows transcript-settings-transcribecpp-section:
 * the invoke seam is scripted through the pristine `@tauri-apps/api/core` file
 * URL plus the `window.__TAURI_INTERNALS__` shim, and every mocked module is
 * restored in `afterAll` because Bun leaks `mock.module` across files.
 */
import React from 'react';
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import en from '../../src/i18n/locales/en/translation.json';
import ru from '../../src/i18n/locales/ru/translation.json';

// Pristine exports captured BEFORE any mock is installed (Bun module mocks
// persist across test files in one process).
const originalPaths = [
  '../../src/components/ui/switch',
  '../../src/components/ui/select',
  '../../src/components/ui/tooltip',
  '../../src/components/AppLanguageSelector',
  '../../src/components/ThemeSelector',
  '../../src/contexts/ConfigContext',
  '../../src/lib/app-launch',
  'sonner',
] as const;
const originals = await Promise.all(
  originalPaths.map(async path => [path, { ...(await import(path)) }] as const),
);
afterAll(() => {
  for (const [path, exports] of originals) mock.module(path, () => exports);
});

// The Radix Switch needs a DOM; the card only wires value and callback, so a
// plain recorder keeps the wiring observable (props are spread, so the card's
// `data-testid` identifies which switch a render belongs to).
interface SwitchRender {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  'data-testid'?: string;
}
const switchRenders: SwitchRender[] = [];
mock.module('../../src/components/ui/switch', () => ({
  Switch: (props: SwitchRender) => {
    switchRenders.push(props);
    return <div data-testid={props['data-testid']} />;
  },
}));

// The language selector has its own suite; a marker stub keeps this test free
// of its store bridge while still pinning the row's position inside the card.
mock.module('../../src/components/AppLanguageSelector', () => ({
  AppLanguageSelector: () => <div>APP_LANGUAGE_MARKER</div>,
}));

// The theme selector has its own suite and reads the theme provider (which
// throws without one); a marker stub keeps this test free of that bridge while
// still pinning the row's position as the card's first row.
mock.module('../../src/components/ThemeSelector', () => ({
  ThemeSelector: () => <div>THEME_MARKER</div>,
}));

// The storage rows wrap their path in a Radix tooltip (DOM + portal); plain
// containers keep the rows' text observable.
mock.module('../../src/components/ui/tooltip', () => {
  const Container = ({ children }: any) => <div>{children}</div>;
  return {
    Tooltip: Container,
    TooltipTrigger: Container,
    TooltipContent: Container,
    TooltipProvider: Container,
  };
});

// The notification/storage cards load through the config context; this suite
// only needs PreferenceSettings to render past its loading gates. App launch
// settings ticket 04 moved the «режим вычислений» storage to the launch
// bridge, so the card no longer reads or writes the transcript config at all.
mock.module('../../src/contexts/ConfigContext', () => ({
  useConfig: () => ({
    notificationSettings: null,
    storageLocations: { database: '/db', models: '/models', recordings: '/rec', modelsRoot: '/models-root', logs: '/logs' },
    isLoadingPreferences: false,
    loadPreferences: async () => {},
    updateNotificationSettings: async () => {},
  }),
}));

// Radix Select needs a DOM and a portal; the row only wires value and
// callback, so a plain recorder keeps that wiring observable (the same stub
// shape as transcript-settings-transcribecpp-section). The card has exactly
// one Select, so the single recorded entry is the hardware-acceleration one.
interface SelectRender {
  value: unknown;
  onValueChange?: (value: string) => void;
}
const selectRenders: SelectRender[] = [];
mock.module('../../src/components/ui/select', () => {
  const Container = ({ children }: any) => <div>{children}</div>;
  const Select = ({ children, value, onValueChange }: any) => {
    selectRenders.push({ value, onValueChange });
    return <div>{children}</div>;
  };
  return {
    Select,
    SelectContent: Container,
    SelectGroup: Container,
    SelectItem: Container,
    SelectLabel: Container,
    SelectValue: Container,
    SelectTrigger: Container,
    SelectSeparator: Container,
  };
});

// App launch settings ticket 02/04: the «Показывать окно при запуске» switch
// and the «Аппаратное ускорение» select write through the launch bridge (like
// the app-language bridge, the store seam is mocked at the src/lib boundary).
// Scripted: stored values + whether the writes fail.
let storedShowWindow = true;
let failShowWindowSave = false;
const bridgeCalls: boolean[] = [];
let storedComputeMode: 'auto' | 'vulkan' | 'cpu' = 'auto';
let failComputeModeSave = false;
const computeModeBridgeCalls: string[] = [];
const originalLaunchBridge = { ...(await import('../../src/lib/app-launch')) };
mock.module('../../src/lib/app-launch', () => ({
  ...originalLaunchBridge,
  loadShowWindowOnStart: async () => storedShowWindow,
  saveShowWindowOnStart: async (value: boolean) => {
    bridgeCalls.push(value);
    if (failShowWindowSave) throw new Error('store write refused');
    storedShowWindow = value;
  },
  loadComputeMode: async () => storedComputeMode,
  saveComputeMode: async (mode: 'auto' | 'vulkan' | 'cpu') => {
    computeModeBridgeCalls.push(mode);
    if (failComputeModeSave) throw new Error('store write refused');
    storedComputeMode = mode;
  },
}));

// Autostart runs through the Tauri commands on the invoke seam (Rust wrappers
// over the autostart plugin). Scripted fake + the `window.__TAURI_INTERNALS__`
// shim so the component lands in `invokeCalls` whichever binding it captured.
const realCorePath = new URL('../../node_modules/@tauri-apps/api/core.js', import.meta.url).href;
const originalCore = { ...(await import(realCorePath)) };
interface InvokeCall {
  command: string;
  args?: unknown;
}
const invokeCalls: InvokeCall[] = [];
// Per-test script: the state `api_get_autostart_enabled` reports and whether
// the enable/disable commands fail (registration error simulation).
let registered = false;
let failRegistration = false;
const scriptedInvoke = async (command: string, args?: unknown) => {
  invokeCalls.push({ command, args });
  if (command === 'api_get_autostart_enabled') return registered;
  if (command === 'api_enable_autostart' || command === 'api_disable_autostart') {
    if (failRegistration) throw new Error('os registration refused');
    registered = command === 'api_enable_autostart';
    return undefined;
  }
  return undefined;
};
const mockCore = () => mock.module('@tauri-apps/api/core', () => ({
  ...originalCore,
  invoke: scriptedInvoke,
}));
mockCore();

// Toast recorder: the failure path must surface a warning toast.
const originalSonner = { ...(await import('sonner')) };
const notify = mock((..._args: unknown[]) => {});
mock.module('sonner', () => ({
  ...originalSonner,
  toast: Object.assign(notify, {
    success: notify,
    error: notify,
    info: notify,
    warning: notify,
  }),
}));

// The component reads `t()`; bootstrap the i18n instance so keys resolve.
await import('../../src/i18n');

// Re-evaluate the component under THIS file's mocks (cache-busting specifier,
// same pattern as the transcription-settings section test).
const settingsPath = '../../src/components/PreferenceSettings?v=app-launch-02';
const settingsModule: typeof import('../../src/components/PreferenceSettings') =
  await import(settingsPath);
const { PreferenceSettings } = settingsModule;

beforeEach(() => {
  mockCore();
  (globalThis as unknown as { window: unknown }).window = {
    __TAURI_INTERNALS__: { invoke: scriptedInvoke },
  };
  invokeCalls.length = 0;
  switchRenders.length = 0;
  selectRenders.length = 0;
  registered = false;
  failRegistration = false;
  storedShowWindow = true;
  failShowWindowSave = false;
  bridgeCalls.length = 0;
  storedComputeMode = 'auto';
  failComputeModeSave = false;
  computeModeBridgeCalls.length = 0;
  notify.mockClear();
});

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
});

async function render(): Promise<ReactTestRenderer> {
  await act(async () => {
    renderer = create(<PreferenceSettings />);
  });
  return renderer!;
}

function textOf(view: ReactTestRenderer): string {
  return JSON.stringify(view.toJSON());
}

/** The card's autostart switch, from the most recent render. */
function autostartSwitch(): SwitchRender {
  const entries = switchRenders.filter(s => s['data-testid'] === 'autostart-switch');
  expect(entries.length).toBeGreaterThan(0);
  return entries.at(-1)!;
}

/** The card's show-window switch, from the most recent render. */
function showWindowSwitch(): SwitchRender {
  const entries = switchRenders.filter(s => s['data-testid'] === 'show-window-switch');
  expect(entries.length).toBeGreaterThan(0);
  return entries.at(-1)!;
}

const cardTitle = () => en.settings.general.application!.title as unknown as string;

test('the app card renders the theme and language rows first, then the launch rows', async () => {
  const view = await render();
  const text = textOf(view);

  expect(text).toContain('THEME_MARKER');
  expect(text).toContain('APP_LANGUAGE_MARKER');
  expect(text).toContain(cardTitle());
  expect(text).toContain(en.settings.general.application!.autostart!.label);
  expect(text).toContain(en.settings.general.application!.autostart!.description);
  expect(text).toContain(en.settings.general.application!.showWindow!.label);
  expect(text).toContain(en.settings.general.application!.showWindow!.description);

  // Theme first, language second — both inside the card, before the autostart
  // row; notifications last, after the hardware-acceleration row.
  expect(text.indexOf(cardTitle())).toBeLessThan(text.indexOf('THEME_MARKER'));
  expect(text.indexOf('THEME_MARKER')).toBeLessThan(text.indexOf('APP_LANGUAGE_MARKER'));
  expect(text.indexOf('APP_LANGUAGE_MARKER')).toBeLessThan(
    text.indexOf(en.settings.general.application!.autostart!.label),
  );
  expect(text.indexOf(cardTitle())).toBeLessThan(
    text.indexOf(en.settings.general.notifications.title),
  );
});

test('the switch reflects the OS registration read on open', async () => {
  registered = true;
  const view = await render();

  // The card reads the real registration state through the command on mount.
  expect(invokeCalls.some(c => c.command === 'api_get_autostart_enabled')).toBe(true);
  await act(async () => {});
  expect(autostartSwitch().checked).toBe(true);
  expect(textOf(view)).toBeTruthy();
});

test('turning the switch on registers autostart through the enable command', async () => {
  registered = false;
  await render();
  invokeCalls.length = 0;

  await act(async () => { autostartSwitch().onCheckedChange?.(true); });

  expect(invokeCalls.some(c => c.command === 'api_enable_autostart')).toBe(true);
  expect(autostartSwitch().checked).toBe(true);
});

test('turning the switch off unregisters autostart through the disable command', async () => {
  registered = true;
  await render();
  invokeCalls.length = 0;

  await act(async () => { autostartSwitch().onCheckedChange?.(false); });

  expect(invokeCalls.some(c => c.command === 'api_disable_autostart')).toBe(true);
  expect(autostartSwitch().checked).toBe(false);
});

test('a failed enable shows a localized warning toast and the switch reverts', async () => {
  registered = false;
  failRegistration = true;
  await render();
  invokeCalls.length = 0;

  await act(async () => { autostartSwitch().onCheckedChange?.(true); });

  expect(notify).toHaveBeenCalled();
  const warningCall = notify.mock.calls.find(args => args[0] === en.settings.general.application!.autostart!.enableError);
  expect(warningCall).toBeDefined();
  // The switch is back at the real (off) state — it never claims a registration
  // that the OS refused.
  expect(autostartSwitch().checked).toBe(false);
});

test('the show-window switch reflects the stored choice on open', async () => {
  // Absent/stored-true is the default (current behavior preserved).
  storedShowWindow = true;
  await render();
  await act(async () => {});
  expect(showWindowSwitch().checked).toBe(true);

  storedShowWindow = false;
  await render();
  await act(async () => {});
  expect(showWindowSwitch().checked).toBe(false);
});

test('toggling the show-window switch writes through the preferences bridge', async () => {
  storedShowWindow = true;
  await render();
  await act(async () => {});
  bridgeCalls.length = 0;

  await act(async () => { showWindowSwitch().onCheckedChange?.(false); });

  // The write goes to the single-writer bridge (preferences.json
  // `show_window_on_start`), not through a Rust command.
  expect(bridgeCalls).toEqual([false]);
  expect(invokeCalls.every(c => !c.command.startsWith('api_set'))).toBe(true);
  expect(showWindowSwitch().checked).toBe(false);
});

test('a failed show-window write reverts the switch and toasts', async () => {
  storedShowWindow = true;
  failShowWindowSave = true;
  await render();
  await act(async () => {});
  bridgeCalls.length = 0;

  await act(async () => { showWindowSwitch().onCheckedChange?.(false); });

  const errorCall = notify.mock.calls.find(
    args => args[0] === en.settings.general.application!.showWindow!.saveError,
  );
  expect(errorCall).toBeDefined();
  // The switch is back at the stored (on) state — it never claims a choice
  // the store refused to keep.
  expect(showWindowSwitch().checked).toBe(true);
});

/** The card's hardware-acceleration select, from the most recent render. */
function hardwareSelect(): SelectRender {
  expect(selectRenders.length).toBeGreaterThan(0);
  return selectRenders.at(-1)!;
}

const hardware = () => en.settings.general.application!.hardwareAcceleration!;

test('the hardware-acceleration select renders as the card’s third row with the moved control’s texts', async () => {
  const view = await render();
  const text = textOf(view);

  expect(text).toContain(hardware().label);
  // The shared-mode description moved with the control (verbatim from the
  // deleted Transcription-tab block).
  expect(text).toContain(hardware().description);
  expect(text).toContain(hardware().auto);
  expect(text).toContain(hardware().vulkan);
  expect(text).toContain(hardware().cpu);

  // Third row: after the show-window row, still inside the card (before the
  // notifications card).
  expect(text.indexOf(en.settings.general.application!.showWindow!.label))
    .toBeLessThan(text.indexOf(hardware().label));
  expect(text.indexOf(hardware().label)).toBeLessThan(
    text.indexOf(en.settings.general.notifications.title),
  );
});

test('the hardware-acceleration select shows the mode from the preferences bridge', async () => {
  // Absent/stored-'auto' is the default (ticket 04: the store key is the
  // source of truth, no longer the transcript config).
  storedComputeMode = 'auto';
  await render();
  await act(async () => {});
  expect(hardwareSelect().value).toBe('auto');

  storedComputeMode = 'vulkan';
  await render();
  await act(async () => {});
  expect(hardwareSelect().value).toBe('vulkan');
});

test('changing the mode writes it through the preferences bridge', async () => {
  storedComputeMode = 'auto';
  await render();
  await act(async () => {});
  invokeCalls.length = 0;
  computeModeBridgeCalls.length = 0;

  await act(async () => { hardwareSelect().onValueChange?.('vulkan'); });
  await act(async () => {});

  // The write goes to the single-writer bridge (preferences.json
  // `compute_mode`), not through a Rust command; the transcript-config
  // save no longer carries the mode (ticket 04).
  expect(computeModeBridgeCalls).toEqual(['vulkan']);
  expect(invokeCalls.every(c => c.command !== 'api_save_transcript_config')).toBe(true);
  // The select mirrors the new value immediately.
  expect(hardwareSelect().value).toBe('vulkan');
});

test('a failed compute-mode write reverts the select and toasts', async () => {
  storedComputeMode = 'auto';
  failComputeModeSave = true;
  await render();
  await act(async () => {});
  computeModeBridgeCalls.length = 0;

  await act(async () => { hardwareSelect().onValueChange?.('vulkan'); });
  await act(async () => {});

  const errorCall = notify.mock.calls.find(
    args => args[0] === en.settings.general.application!.hardwareAcceleration!.saveError,
  );
  expect(errorCall).toBeDefined();
  // The select is back at the stored value — it never claims a mode the
  // store refused to keep.
  expect(hardwareSelect().value).toBe('auto');
});

test('the hardware-acceleration strings render in Russian from the ru catalog', async () => {
  const { default: i18n } = await import('../../src/i18n');
  await act(async () => { await i18n.changeLanguage('ru'); });
  try {
    const text = textOf(await render());
    expect(text).toContain(ru.settings.general.application!.hardwareAcceleration!.label);
    expect(text).toContain(ru.settings.general.application!.hardwareAcceleration!.description);
    expect(text).toContain(ru.settings.general.application!.hardwareAcceleration!.auto);
  } finally {
    await act(async () => { await i18n.changeLanguage('en'); });
  }
});

test('the autostart strings render in Russian from the ru catalog', async () => {
  const { default: i18n } = await import('../../src/i18n');
  await act(async () => { await i18n.changeLanguage('ru'); });
  try {
    const text = textOf(await render());
    expect(text).toContain(ru.settings.general.application!.title);
    expect(text).toContain(ru.settings.general.application!.autostart!.label);
    expect(text).toContain(ru.settings.general.application!.showWindow!.label);
    expect(text).not.toContain(cardTitle());
  } finally {
    await act(async () => { await i18n.changeLanguage('en'); });
  }
});

/** The storage row's «Открыть папку» button, by which folder it opens. */
function storageOpenButton(folder: 'recordings' | 'models' | 'logs') {
  const [button] = renderer!.root.findAll(
    (node) => node.props?.['data-testid'] === `storage-${folder}-open`,
  );
  expect(button, `storage-${folder}-open button`).toBeDefined();
  return button;
}

test('the data-location card shows the recordings, models and logs paths', async () => {
  // Pin the catalog language: the full-suite run leaks i18n global state
  // across files (the same cross-file pollution that fails the sibling
  // en/ru catalog tests), so an explicit language keeps the catalog-text
  // assertions deterministic.
  const { default: i18n } = await import('../../src/i18n');
  await act(async () => { await i18n.changeLanguage('en'); });
  const view = await render();
  const text = textOf(view);

  expect(text).toContain(en.settings.general.storage.title);
  expect(text).toContain(en.settings.general.storage.recordings);
  expect(text).toContain(en.settings.general.storage.models);
  expect(text).toContain(en.settings.general.storage.logs);
  // Each path comes from the storage-locations seam (the mock above): the
  // models row shows the shared `<app_data>/models` root, the logs row the
  // startup logger directory.
  expect(text).toContain('/rec');
  expect(text).toContain('/models-root');
  expect(text).toContain('/logs');
});

test('the data-location card dropped the explanatory paragraphs', async () => {
  const view = await render();
  const text = textOf(view);

  // The app settings redesign deleted the description and the database/models
  // note from the «Расположение данных» card.
  expect(text).not.toContain('Здесь Самобранка хранит данные записей');
  expect(text).not.toContain('База данных и модели хранятся вместе');
});

test('the recordings row opens the recordings folder', async () => {
  await render();
  invokeCalls.length = 0;

  await act(async () => { storageOpenButton('recordings').props.onClick(); });

  expect(invokeCalls.some(c => c.command === 'open_recordings_folder')).toBe(true);
});

test('the models row opens the shared models folder', async () => {
  await render();
  invokeCalls.length = 0;

  await act(async () => { storageOpenButton('models').props.onClick(); });

  expect(invokeCalls.some(c => c.command === 'open_models_folder')).toBe(true);
});

test('the logs row opens the app logs folder', async () => {
  await render();
  invokeCalls.length = 0;

  await act(async () => { storageOpenButton('logs').props.onClick(); });

  expect(invokeCalls.some(c => c.command === 'open_logs_folder')).toBe(true);
});
