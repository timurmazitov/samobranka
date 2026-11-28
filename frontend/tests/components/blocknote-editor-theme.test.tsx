import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

/**
 * Spec решение 11: the notes/summary BlockNote editor follows the app's
 * resolved theme instead of a hardcoded `light`. The BlockNote machinery is
 * stubbed at the module seams (the editor factory, the view, the styles) and
 * the theme seam is `useTheme` (mocked on the `src/contexts/ThemeContext`
 * bridge, never inside the component): the tests capture the props
 * `BlockNoteView` receives and pin them to the resolved app theme — `system`
 * never reaches the editor, only the resolved `light`/`dark`.
 */

const originalBlockNoteReact = { ...await import('@blocknote/react') };
const originalBlockNoteShadcn = { ...await import('@blocknote/shadcn') };
const originalThemeContext = { ...await import('../../src/contexts/ThemeContext') };

// The resolved app theme the mocked useTheme reports; each test sets it.
let resolvedTheme: 'light' | 'dark' = 'light';

mock.module('../../src/contexts/ThemeContext', () => ({
  ...originalThemeContext,
  useTheme: () => ({
    theme: resolvedTheme,
    resolvedTheme,
    ready: true,
    setTheme: async () => {},
  }),
}));

// useCreateBlockNote builds a real tiptap editor, which needs a DOM; the fake
// covers exactly what the component touches on mount.
const fakeEditor = {
  document: [],
  onChange: () => () => {},
};
mock.module('@blocknote/react', () => ({
  useCreateBlockNote: () => fakeEditor,
}));

// The surface under test: capture the props BlockNoteView receives.
let viewProps: Record<string, any> | undefined;
mock.module('@blocknote/shadcn', () => ({
  BlockNoteView: (props: any) => {
    viewProps = props;
    return <div data-blocknote-view="true" />;
  },
}));
mock.module('@blocknote/shadcn/style.css', () => ({}));
mock.module('@blocknote/core/fonts/inter.css', () => ({}));

afterAll(() => {
  // bun's mock.module leaks across files: restore the real modules.
  mock.module('../../src/contexts/ThemeContext', () => originalThemeContext);
  mock.module('@blocknote/react', () => originalBlockNoteReact);
  mock.module('@blocknote/shadcn', () => originalBlockNoteShadcn);
});

await import('../../src/i18n');
const Editor = (await import('../../src/components/BlockNoteEditor/Editor')).default;

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  viewProps = undefined;
  resolvedTheme = 'light';
});

async function renderEditor() {
  await act(async () => {
    renderer = create(<Editor />);
  });
}

test('the editor view follows the resolved dark app theme', async () => {
  resolvedTheme = 'dark';
  await renderEditor();

  expect(viewProps?.theme).toBe('dark');
});

test('the editor view keeps the light theme in light mode', async () => {
  resolvedTheme = 'light';
  await renderEditor();

  expect(viewProps?.theme).toBe('light');
});
