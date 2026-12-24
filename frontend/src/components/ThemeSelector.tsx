'use client';

import { useTranslation } from 'react-i18next';

import { useTheme } from '@/contexts/ThemeContext';
import { normalizeTheme, type AppTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const THEME_OPTIONS: readonly AppTheme[] = ['system', 'light', 'dark'];

/**
 * Interface theme picker. Writes the choice through the theme provider, which
 * applies it immediately and persists it. Rendered as the first row of the
 * «Приложение» card on the General tab (`PreferenceSettings`); the parent owns
 * the card and the row divider, so a divider is requested through
 * `className`. The legacy settings modal is unreachable and was allowed to
 * duplicate this switch (app settings redesign decision).
 */
export function ThemeSelector({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { theme, setTheme } = useTheme();

  // Literal t() keys (not a template) so the i18n-usage guard checks them
  // against the catalogs.
  const optionLabels: Record<AppTheme, string> = {
    system: t('theme.options.system'),
    light: t('theme.options.light'),
    dark: t('theme.options.dark'),
  };

  return (
    <div className={cn('flex items-center justify-between gap-6', className)}>
      <div>
        <p className="font-medium text-foreground">{t('theme.title')}</p>
        <p className="text-sm text-muted-foreground">{t('theme.description')}</p>
      </div>
      <Select
        value={theme}
        onValueChange={(value) => setTheme(normalizeTheme(value))}
      >
        <SelectTrigger className="w-56" data-testid="theme-select">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {THEME_OPTIONS.map((option) => (
            <SelectItem key={option} value={option}>
              {optionLabels[option]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
