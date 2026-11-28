import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

/**
 * Spec решение 11: the summary view's markdown surface (BlockNoteSummaryView
 * renders `BlockNoteView` directly for the markdown format) follows the app's
 * resolved theme instead of a hardcoded `light`. Modeled on
 * `blocknote-summary-view-save.test.tsx`: the BlockNote machinery is stubbed
 * at the module seams, the theme seam is a mocked `useTheme`, and the real
 * view is imported through the query suffix because other suites in this
 * process stub the BlockNoteSummaryView module (the documented
 * mock-pollution convention).
 */

const originalDynamic = { ...await import('next/dynamic') };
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

// The child Editor (a next/dynamic import in the view) is not rendered on the
// markdown path; the stub keeps the dynamic import inert.
mock.module('next/dynamic', () => ({
  default: () => () => <div data-editor="true" />,
}));

// useCreateBlockNote builds a real tiptap editor, which needs a DOM; the fake
// covers exactly what the view's markdown path touches.
const fakeEditor = {
  document: [],
  transact: (fn: any) => fn(),
  tryParseMarkdownToBlocks: async () => [],
  replaceBlocks: () => {},
  blocksToMarkdownLossy: async () => 'markdown',
  // The find-highlight effect runs on mount with an empty match list; the
  // fake covers the two members applyFindHighlights touches.
  prosemirrorState: { doc: { forEach: () => {} } },
  exec: (command: any) => command({ tr: { setMeta: () => ({}) } }, () => {}),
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

afterAll(() => {
  // bun's mock.module leaks across files: restore the real modules.
  mock.module('../../src/contexts/ThemeContext', () => originalThemeContext);
  mock.module('next/dynamic', () => originalDynamic);
  mock.module('@blocknote/react', () => originalBlockNoteReact);
  mock.module('@blocknote/shadcn', () => originalBlockNoteShadcn);
});

await import('../../src/i18n');
// @ts-expect-error bun resolves the query-suffixed specifier; tsc does not.
const { BlockNoteSummaryView } = await import('../../src/components/AISummary/BlockNoteSummaryView?real') as typeof import('../../src/components/AISummary/BlockNoteSummaryView');

const MARKDOWN_SUMMARY = { markdown: '## Notes\n\nThe team agreed on the plan.' } as any;

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
  viewProps = undefined;
  resolvedTheme = 'light';
});

async function renderMarkdownSummary() {
  await act(async () => {
    renderer = create(<BlockNoteSummaryView summaryData={MARKDOWN_SUMMARY} />);
  });
}

test('the markdown summary view follows the resolved dark app theme', async () => {
  resolvedTheme = 'dark';
  await renderMarkdownSummary();

  expect(viewProps?.theme).toBe('dark');
});

test('the markdown summary view keeps the light theme in light mode', async () => {
  resolvedTheme = 'light';
  await renderMarkdownSummary();

  expect(viewProps?.theme).toBe('light');
});
