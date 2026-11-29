'use client';

import { useState } from 'react';
import { Globe, Pin } from 'lucide-react';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { LanguagePickerPopover } from '@/components/LanguagePickerPopover';
import { useRecentLanguages } from '@/hooks/useRecentLanguages';
import { labelForCode } from '@/lib/summary-languages';
import { useTranslation } from 'react-i18next';

export function SummaryLanguageSettings() {
  const { t } = useTranslation();
  const { recents, pinned, addRecent, removeRecent, setPinned } = useRecentLanguages();
  const [pickerOpen, setPickerOpen] = useState(false);

  const togglePin = (code: string) => {
    setPinned(pinned === code ? null : code);
  };

  return (
    <div className="bg-card rounded-lg border border-border p-6 shadow-sm relative">
      <div className="flex items-center gap-2 mb-2">
        <Globe size={18} className="text-muted-foreground" />
        <h3 className="text-lg font-semibold text-foreground">{t('settingsSummary.language.title')}</h3>
      </div>
      <p className="text-sm text-muted-foreground mb-4">
        {t('settingsSummary.language.description')}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {recents.map((code) => {
          const isPinned = pinned === code;
          return (
            <span
              key={code}
              className={`inline-flex items-center rounded-full border text-sm overflow-hidden ${
                isPinned
                  ? 'bg-primary/10 border-primary/30 text-primary dark:bg-[#3994BC26] dark:border-[#3994BC55] dark:text-blue-200'
                  : 'bg-muted border-border text-foreground'
              }`}
            >
              <button
                type="button"
                aria-label={isPinned
                  ? t('settingsSummary.language.unpinAria', { language: labelForCode(code) })
                  : t('settingsSummary.language.pinAria', { language: labelForCode(code) })}
                aria-pressed={isPinned}
                title={isPinned ? t('settingsSummary.language.clickToUnset') : t('settingsSummary.language.clickToSet')}
                onClick={() => togglePin(code)}
                className={`flex items-center gap-1.5 pl-3 pr-2 py-1 hover:brightness-95 active:brightness-90 ${
                  isPinned ? 'text-primary dark:text-blue-200' : 'text-foreground'
                }`}
              >
                <Pin
                  size={14}
                  className={isPinned ? 'text-primary dark:text-[#48A0C7]' : 'text-muted-foreground'}
                  fill={isPinned ? 'currentColor' : 'none'}
                />
                {labelForCode(code)}
              </button>
              <button
                type="button"
                aria-label={t('settingsSummary.language.removeAria', { language: labelForCode(code) })}
                onClick={() => removeRecent(code)}
                className={`pr-2.5 pl-0.5 py-1 leading-none ${isPinned ? 'text-primary/70 hover:text-primary dark:text-[#48A0C7] dark:hover:text-[#53A5CA]' : 'text-muted-foreground hover:text-foreground'}`}
              >
                ×
              </button>
            </span>
          );
        })}

        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={recents.length >= 5}
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-input px-3 py-1 text-sm text-muted-foreground hover:border-muted-foreground/50 dark:hover:border-gray-500 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('settingsSummary.language.add')}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-auto p-0 border-0 shadow-none bg-transparent">
            <LanguagePickerPopover
              mode="settings"
              value={null}
              onChange={(code) => {
                if (code) addRecent(code);
                setPickerOpen(false);
              }}
              onClose={() => setPickerOpen(false)}
            />
          </PopoverContent>
        </Popover>
      </div>

      <p className="text-xs text-muted-foreground mt-3">
        {pinned
          ? t('settingsSummary.language.pinnedHint', { language: labelForCode(pinned) })
          : t('settingsSummary.language.defaultHint')}
      </p>
    </div>
  );
}
