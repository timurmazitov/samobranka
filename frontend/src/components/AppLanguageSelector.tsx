'use client';

import { useTranslation } from 'react-i18next';

import { SUPPORTED_LANGUAGES, normalizeAppLanguage } from '@/i18n';
import { useAppLanguage } from '@/contexts/LanguageContext';
import { cn } from '@/lib/utils';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

/**
 * Interface language picker. Writes the choice through the language provider,
 * which persists it and retranslates the app immediately. Rendered as the
 * second row of the «Приложение» card on the General tab
 * (`PreferenceSettings`); the parent owns the card and the row divider, so a
 * divider is requested through `className`.
 */
export function AppLanguageSelector({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { language, setLanguage } = useAppLanguage();

  return (
    <div className={cn('flex items-center justify-between gap-6', className)}>
      <div>
        <p className="font-medium text-foreground">{t('appLanguage.title')}</p>
        <p className="text-sm text-muted-foreground">{t('appLanguage.description')}</p>
      </div>
      <Select
        value={language}
        onValueChange={(value) => setLanguage(normalizeAppLanguage(value))}
      >
        <SelectTrigger className="w-56" data-testid="app-language-select">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SUPPORTED_LANGUAGES.map((option) => (
            <SelectItem key={option.code} value={option.code}>
              <span lang={option.code}>{option.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
