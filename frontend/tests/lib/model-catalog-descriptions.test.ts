import { describe, expect, test } from 'bun:test';

import { sanitizeModelNameForKey } from '../../src/lib/builtin-ai';
import en from '../../src/i18n/locales/en/translation.json';
import ru from '../../src/i18n/locales/ru/translation.json';

/**
 * Catalog-vs-catalog guard (native-i18n spec D6).
 *
 * Model-card descriptions are localized in the frontend catalogs, resolved by
 * the model `family` (`models.transcribeCpp.descriptions.<family>` /
 * `models.audioCpp.descriptions.<family>`), following the `taskLabel()`
 * precedent. The Rust static catalogs remain the source of truth for which
 * families exist, so the guard parses their `family:` declarations out of the
 * `.rs` sources and requires every family — and only those families — to have
 * a description key in BOTH locales. This is the ticket-04 consequence: a
 * newly added model without keys must fail here rather than render an empty
 * card, and a removed model must not leave orphan keys behind.
 *
 * Parsing regex: every catalogued model declares exactly one `family: "..."`
 * entry line (macro input in transcribe.cpp, struct field in audio.cpp). The
 * macro's own `family: $family:expr` has no quoted literal, so it cannot
 * produce a false positive; the `EXPECTED`/`RUSSIAN_CAPABLE` test constants
 * are plain string arrays, likewise invisible to the regex. The non-empty
 * assertions below keep a broken regex from passing vacuously.
 *
 * The BuiltInAI catalog (`summary/summary_engine/models.rs`) works the same
 * way but keys on the model `name` instead of a `family`: the guard parses
 * `name:` declarations strictly (a `^\s*name:` anchor cannot capture
 * `display_name:`, which does not start the word `name` at a line start) and
 * requires a key per sanitized model name — the shared `sanitizeModelNameForKey`
 * from `lib/builtin-ai.ts`, the same function the resolve helper uses, so the
 * guard and the UI can never disagree about the key.
 */

const TRANSCRIBE_CPP_CATALOG = '../../src-tauri/src/transcribe_cpp_engine/catalog.rs';
const AUDIO_CPP_CATALOG = '../../src-tauri/src/audio_cpp_engine/catalog.rs';
const BUILTIN_AI_CATALOG = '../../src-tauri/src/summary/summary_engine/models.rs';

const FAMILY_RE = /family:\s*"([^"]+)"/g;
/** Anchored at the line start so `display_name:` can never match. */
const BUILTIN_NAME_RE = /^\s*name:\s*"([^"]+)"/gm;

async function familiesIn(rustCatalogPath: string): Promise<string[]> {
  const source = await Bun.file(new URL(rustCatalogPath, import.meta.url)).text();
  return [...source.matchAll(FAMILY_RE)].map(match => match[1]);
}

async function modelNamesIn(rustCatalogPath: string): Promise<string[]> {
  const source = await Bun.file(new URL(rustCatalogPath, import.meta.url)).text();
  return [...source.matchAll(BUILTIN_NAME_RE)].map(match => match[1]);
}

/** The localized descriptions for one manager, keyed by family. */
function descriptions(catalog: unknown, manager: 'transcribeCpp' | 'audioCpp' | 'builtIn'): Record<string, unknown> {
  const node = (catalog as Record<string, any>).models?.[manager]?.descriptions;
  return node !== null && typeof node === 'object' ? node : {};
}

async function expectFamilyKeys(
  manager: 'transcribeCpp' | 'audioCpp',
  rustCatalogPath: string,
  minimumFamilies: number,
) {
  const families = await familiesIn(rustCatalogPath);
  // A broken regex must not pass vacuously.
  expect(families.length).toBeGreaterThanOrEqual(minimumFamilies);
  expect(new Set(families).size).toBe(families.length); // each family once

  for (const [language, catalog] of Object.entries({ en, ru })) {
    const keys = descriptions(catalog, manager);
    const missing = families.filter(family => typeof keys[family] !== 'string' || !keys[family].trim());
    expect({ language, missing }).toEqual({ language, missing: [] });
    // No orphan keys: removing a model from the Rust catalog must update the locales.
    const orphan = Object.keys(keys).filter(family => !families.includes(family));
    expect({ language, orphan }).toEqual({ language, orphan: [] });
  }
}

async function expectBuiltInModelKeys(minimumModels: number) {
  // The catalog is keyed by the sanitized model name, resolved through the
  // very same function the resolve helper uses.
  const names = await modelNamesIn(BUILTIN_AI_CATALOG);
  // A broken regex must not pass vacuously.
  expect(names.length).toBeGreaterThanOrEqual(minimumModels);
  expect(new Set(names).size).toBe(names.length); // each model once

  const keys = names.map(sanitizeModelNameForKey);
  expect(new Set(keys).size).toBe(keys.length); // sanitized names stay distinct

  for (const [language, catalog] of Object.entries({ en, ru })) {
    const descriptionsByManager = descriptions(catalog, 'builtIn');
    const missing = keys.filter(key => typeof descriptionsByManager[key] !== 'string' || !descriptionsByManager[key].trim());
    expect({ language, missing }).toEqual({ language, missing: [] });
    // No orphan keys: removing a model from the Rust catalog must update the locales.
    const orphan = Object.keys(descriptionsByManager).filter(key => !keys.includes(key));
    expect({ language, orphan }).toEqual({ language, orphan: [] });
  }
}

describe('model catalog descriptions', () => {
  test('every transcribe.cpp family has a description key in both locales', async () => {
    await expectFamilyKeys('transcribeCpp', TRANSCRIBE_CPP_CATALOG, 10);
  });

  test('every audio.cpp family has a description key in both locales', async () => {
    await expectFamilyKeys('audioCpp', AUDIO_CPP_CATALOG, 1);
  });

  test('every BuiltInAI model name has a description key in both locales', async () => {
    await expectBuiltInModelKeys(4);
  });
});
