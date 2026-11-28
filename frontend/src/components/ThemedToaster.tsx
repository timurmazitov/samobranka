'use client';

import { Toaster } from 'sonner';
import { useTheme } from '@/contexts/ThemeContext';

/**
 * The app-wide toast surface, themed (spec решение 11): sonner's `theme` prop
 * switches its light/dark styling, so the toasts follow the app's resolved
 * theme instead of the OS setting. The root layout renders this inside the
 * theme provider; the rest of the toaster configuration (bottom-center,
 * richColors — status hues stay in both themes — and the close button) is
 * unchanged.
 */
export function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return <Toaster position="bottom-center" richColors closeButton theme={resolvedTheme} />;
}
