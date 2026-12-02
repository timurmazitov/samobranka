/**
 * The summary backend-fallback warning (ticket 07): when a BuiltInAI summary
 * generation falls back to a different compute backend than the shared
 * «режим вычислений» setting requested (Vulkan → CPU on a machine without a
 * working Vulkan driver), native code emits `summary-backend-warning` once
 * per generation job, before generation starts; this module words it as a
 * translated sonner toast. The toast dedups to at most one per app session
 * (the native WARN log stays per-fallback), and every fallback toasts —
 * including `auto` mode, the deliberate divergence from transcribe.cpp's
 * silent degradation the diarization warning already made: the autodetect
 * can be wrong exactly on the user's machine.
 *
 * Mirrors the diarization pattern in `diarization.ts`
 * (`showDiarizationBackendWarning`): the pure seam lives here so unit tests
 * import it without a Tauri bridge; the production listener that injects
 * sonner's `toast` is `SummaryBackendWarningToastProvider`.
 */

import i18n from '@/i18n';

/**
 * The native channel announcing that a summary generation fell back to a
 * different compute backend than the one requested. Emitted once per
 * generation job, right after the sidecar's eager `prepare` reports the
 * fallback and before the first chunk generates.
 */
export const SUMMARY_BACKEND_WARNING_EVENT = 'summary-backend-warning';

/**
 * Payload of the `summary-backend-warning` event. The backend tokens are the
 * sidecar protocol strings (`auto` / `vulkan` / `cpu`): `requested` is the
 * token the generation asked for, `actual` the one the model runs on. The
 * structured pair — not a ready-made sentence — is what lets the toast be
 * fully translated.
 */
export interface SummaryBackendWarningPayload {
  /** The meeting whose summary generation fell back. */
  meeting_id: string;
  /** The compute-backend token the generation asked for. */
  requested: string;
  /** The compute-backend token the model actually runs on. */
  actual: string;
}

/** What a backend-fallback warning toast needs from the toast library. */
export interface SummaryBackendWarningToast {
  warning(message: string, options?: { description?: string }): void;
}

/**
 * Whether the backend-fallback warning already toasted in this app session.
 * The dedup lives on the frontend (the native WARN log stays per-fallback):
 * the toast interrupts once, and every later fallback in the same session
 * stays silent.
 */
let backendWarningToasted = false;

/** Starts a fresh "app session" for the warning latch (tests). */
export function resetSummaryBackendWarningLatch(): void {
  backendWarningToasted = false;
}

/**
 * The one place that words a summary backend fallback. The title and the
 * description both come from the catalog; the description interpolates the
 * payload's backend tokens, so the sentence stays truthful for any
 * requested/actual pair. At most one toast per app session (see the latch
 * above).
 */
export function showSummaryBackendWarning(
  toast: SummaryBackendWarningToast,
  payload: SummaryBackendWarningPayload,
): void {
  if (backendWarningToasted) return;
  backendWarningToasted = true;
  toast.warning(i18n.t('toasts.summary.backendFallback'), {
    description: i18n.t('toasts.summary.backendFallbackDescription', {
      requested: payload.requested,
      actual: payload.actual,
    }),
  });
}
