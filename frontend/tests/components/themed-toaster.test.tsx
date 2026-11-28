import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

/**
 * Spec решение 11: the app's toast surface follows the resolved app theme.
 * `ThemedToaster` is the small client wrapper the root layout renders inside
 * the theme provider; it reads `useTheme` and passes the resolved theme to
 * sonner's `Toaster` while keeping the existing toaster configuration
 * (bottom-center, richColors, closeButton) untouched.
 */

const originalSonner = { ...await import('sonner') };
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

// The surface under test: capture the props sonner's Toaster receives.
let toasterProps: Record<string, any> | undefined;
mock.module('sonner', () => ({
  ...originalSonner,
  Toaster: (props: any) => {
    toasterProps = props;
    return <div data-toaster="true" />;
  },
}));

afterAll(() => {
  // bun's mock.module leaks across files: restore the real modules.
  mock.module('../../src/contexts/ThemeContext', () => originalThemeContext);
  mock.module('sonner', () => originalSonner);
});

const { ThemedToaster } = await import('../../src/components/ThemedToaster');

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  toasterProps = undefined;
  resolvedTheme = 'light';
});

async function renderToaster() {
  await act(async () => {
    renderer = create(<ThemedToaster />);
  });
}

test('the toaster follows the resolved dark app theme', async () => {
  resolvedTheme = 'dark';
  await renderToaster();

  expect(toasterProps?.theme).toBe('dark');
});

test('the toaster keeps the light theme in light mode', async () => {
  resolvedTheme = 'light';
  await renderToaster();

  expect(toasterProps?.theme).toBe('light');
});

test('the toaster keeps the existing configuration', async () => {
  await renderToaster();

  expect(toasterProps?.position).toBe('bottom-center');
  expect(toasterProps?.richColors).toBe(true);
  expect(toasterProps?.closeButton).toBe(true);
});
