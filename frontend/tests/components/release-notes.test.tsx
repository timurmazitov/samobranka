import React from 'react';
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { ReleaseNotes } from '../../src/components/ReleaseNotes';

/**
 * The update dialog's changelog renders the manifest's GitHub release body as
 * Markdown (headings, bold, lists) instead of raw text, and every link opens
 * in the system browser through the project's target="_blank" pattern.
 */

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
});

const NOTES = [
  '## Что нового в версии 1.5.0',
  '',
  '### Ускорение на видеокарте',
  '- **GPU-саммаризация на Windows — впервые.** Конспекты встреч работают с Vulkan.',
  '- See [#12](https://github.com/timurmazitov/samobranka/issues/12)',
].join('\n');

async function renderNotes(body: string = NOTES) {
  await act(async () => {
    renderer = create(<ReleaseNotes body={body} />);
  });
  return renderer!.toJSON();
}

function collectTypes(node: any, type: string): any[] {
  if (node == null) return [];
  const nodes = Array.isArray(node) ? node : [node];
  return nodes.flatMap((child: any) => [
    ...(child?.type === type ? [child] : []),
    ...collectTypes(child?.children, type),
  ]);
}

test('renders release notes as markdown structure, not raw text', async () => {
  const tree = await renderNotes();
  const json = JSON.stringify(tree);

  // The raw markdown markers must not leak into the rendered output.
  expect(json).not.toContain('## Что нового');
  expect(json).not.toContain('**GPU');

  const h2 = collectTypes(tree, 'h2');
  const h3 = collectTypes(tree, 'h3');
  const strong = collectTypes(tree, 'strong');
  const listItems = collectTypes(tree, 'li');

  expect(h2).toHaveLength(1);
  expect(JSON.stringify(h2[0])).toContain('Что нового в версии 1.5.0');
  expect(h3).toHaveLength(1);
  expect(strong.length).toBeGreaterThanOrEqual(1);
  expect(JSON.stringify(strong[0])).toContain('GPU-саммаризация на Windows — впервые.');
  expect(listItems).toHaveLength(2);
});

test('links render as external anchors that open in the system browser', async () => {
  const tree = await renderNotes();
  const anchors = collectTypes(tree, 'a');

  expect(anchors).toHaveLength(1);
  expect(anchors[0].props.href).toBe('https://github.com/timurmazitov/samobranka/issues/12');
  expect(anchors[0].props.target).toBe('_blank');
  expect(anchors[0].props.rel).toBe('noopener noreferrer');
});

test('raw html in the release body is not rendered', async () => {
  const tree = await renderNotes('Safe text <img src="x" onerror="alert(1)" />');
  const json = JSON.stringify(tree);

  expect(collectTypes(tree, 'img')).toHaveLength(0);
  // The literal markup is escaped into text instead of becoming an element.
  expect(json).toContain('<img');
});

test('keeps the scrollable muted container of the update dialog', async () => {
  const tree = await renderNotes();
  const container = (Array.isArray(tree) ? tree[0] : tree) as any;

  expect(container.props.className).toContain('bg-muted');
  expect(container.props.className).toContain('max-h-40');
  expect(container.props.className).toContain('overflow-y-auto');
});
