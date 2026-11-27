/**
 * Applies the mirrored interface theme before first paint so a dark-themed
 * start does not flash white. Loaded as the first element of <body> (see
 * `src/app/layout.tsx`); an external file because the CSP
 * (`default-src 'self'`) forbids inline scripts.
 *
 * Reads only the localStorage mirror (`theme`, written by `src/lib/theme.ts`)
 * — the store reconciliation happens later in the ThemeProvider. A missing or
 * corrupt mirror means the theme is unknown: the script does nothing and the
 * default light theme stays.
 */
(function () {
  try {
    var theme = window.localStorage.getItem('theme');
    if (theme !== 'light' && theme !== 'dark' && theme !== 'system') return;
    var dark =
      theme === 'dark' ||
      (theme === 'system' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
    var root = document.documentElement;
    root.classList.toggle('dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
  } catch (error) {
    // No usable mirror (or no storage at all): the light default stays.
  }
})();
