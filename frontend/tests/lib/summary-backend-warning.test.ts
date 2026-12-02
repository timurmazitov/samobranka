/**
 * The summary backend-fallback toast (ticket 07): the native
 * `summary-backend-warning` event carries the requested/actual backend token
 * pair, and the frontend words it as a translated sonner toast, deduped to
 * at most one per app session (the native WARN log stays per-fallback).
 * Mirrors the diarization backend-warning tests in live-diarization.test.ts.
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test';
import en from '../../src/i18n/locales/en/translation.json';
import ru from '../../src/i18n/locales/ru/translation.json';
import {
  SUMMARY_BACKEND_WARNING_EVENT,
  resetSummaryBackendWarningLatch,
  showSummaryBackendWarning,
} from '../../src/lib/summaryBackendWarning';

describe('showSummaryBackendWarning', () => {
  // The once-per-app-session latch is module state; every test starts a
  // "fresh session".
  beforeEach(() => {
    resetSummaryBackendWarningLatch();
  });

  function recorder() {
    const warning = mock((_message: string, _options?: { description?: string }) => {});
    return { toast: { warning }, warning };
  }

  test('the event channel matches the native emitter', () => {
    expect(SUMMARY_BACKEND_WARNING_EVENT).toBe('summary-backend-warning');
  });

  test('words the fallback from the catalog, interpolating the payload backend tokens', () => {
    const { toast, warning } = recorder();

    showSummaryBackendWarning(toast, {
      meeting_id: 'meeting-42',
      requested: 'vulkan',
      actual: 'cpu',
    });

    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0]).toEqual([
      en.toasts.summary.backendFallback,
      {
        description: en.toasts.summary.backendFallbackDescription
          .replace('{{requested}}', 'vulkan')
          .replace('{{actual}}', 'cpu'),
      },
    ]);
  });

  test('the fallback strings never need the bare «бэкенд»/«backend» noun (glossary)', () => {
    // GLOSSARY: the bare word «бэкенд» is an _Avoid_ for the compute-backend
    // term, so the user-facing strings put the token itself in the subject
    // slot («…потому что {{requested}} недоступен» / "…because {{requested}}
    // is unavailable") instead of naming a backend.
    for (const catalog of [en, ru]) {
      expect(catalog.toasts.summary.backendFallback).not.toMatch(/бэкенд|backend/i);
      expect(catalog.toasts.summary.backendFallbackDescription).not.toMatch(
        /бэкенд|backend/i,
      );
    }
  });

  test('toasts at most once per app session, however many generations fall back', () => {
    const { toast, warning } = recorder();

    showSummaryBackendWarning(toast, {
      meeting_id: 'meeting-1',
      requested: 'vulkan',
      actual: 'cpu',
    });
    showSummaryBackendWarning(toast, {
      meeting_id: 'meeting-2',
      requested: 'auto',
      actual: 'cpu',
    });

    expect(warning).toHaveBeenCalledTimes(1);
  });
});
