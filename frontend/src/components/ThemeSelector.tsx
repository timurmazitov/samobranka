'use client';

import { useTranslation } from 'react-i18next';

import { useTheme } from '@/contexts/ThemeContext';
import { normalizeTheme, type AppTheme } from '@/lib/theme';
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
 * applies it immediately and persists it. Rendered on the General settings
 * tab only — the legacy settings modal must not duplicate it (spec decision
 * 7), so it lives next to `PreferenceSettings`, not inside it.
 */
export function ThemeSelector() {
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
    <div className="bg-card rounded-lg border border-border p-6 shadow-sm">
      <div className="flex items-center justify-between gap-6">
        <div>
          <h3 className="text-lg font-semibold text-foreground mb-2">
            {t('theme.title')}
          </h3>
          <p className="text-sm text-muted-foreground">{t('theme.description')}</p>
        </div>
        <Select
          value={theme}
          onValueChange={(value) => setTheme(normalizeTheme(value))}
        >
          <SelectTrigger className="w-56">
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
    </div>
  );
}
