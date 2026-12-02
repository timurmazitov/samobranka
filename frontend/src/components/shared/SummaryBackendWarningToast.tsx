'use client';

import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';

import {
  SUMMARY_BACKEND_WARNING_EVENT,
  showSummaryBackendWarning,
  type SummaryBackendWarningPayload,
} from '@/lib/summaryBackendWarning';

/**
 * App-level listener for the native `summary-backend-warning` event
 * (ticket 07), mounted once at the layout level like
 * `DownloadProgressToastProvider`: a summary fallback is app-global news,
 * not per-meeting state, so it needs no store — the pure mapping and the
 * once-per-app-session dedup live in `lib/summaryBackendWarning`, and this
 * provider only injects the production sonner `toast` and the Tauri bridge.
 */
export function SummaryBackendWarningToastProvider() {
  useEffect(() => {
    const unlisten = listen<SummaryBackendWarningPayload>(
      SUMMARY_BACKEND_WARNING_EVENT,
      (event) => {
        showSummaryBackendWarning(toast, event.payload);
      },
    );

    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  return null;
}
