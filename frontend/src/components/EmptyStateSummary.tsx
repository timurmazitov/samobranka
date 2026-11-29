'use client';

import { motion } from 'framer-motion';
import { FileQuestion, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import '@/i18n';

interface EmptyStateSummaryProps {
  onGenerate: () => void;
  hasModel: boolean;
  isGenerating?: boolean;
  error?: string | null;
}

export function EmptyStateSummary({
  onGenerate,
  hasModel,
  isGenerating = false,
  error = null,
}: EmptyStateSummaryProps) {
  const { t } = useTranslation();

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.3, ease: 'easeOut' }}
      className="flex flex-col items-center justify-center h-full p-8 text-center"
    >
      <FileQuestion className="w-16 h-16 text-muted-foreground dark:text-gray-600 mb-4" />
      <h3 className="text-lg font-semibold text-foreground mb-2">
        {t('summary.emptyState.title')}
      </h3>
      <p className="text-sm text-muted-foreground mb-6 max-w-md">
        {t('summary.emptyState.description')}
      </p>

      {error && (
        <p role="alert" className="mb-4 max-w-md rounded-md bg-destructive/10 dark:bg-red-950 px-3 py-2 text-sm text-destructive dark:text-red-400">
          {error}
        </p>
      )}

      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <div>
              <Button
                onClick={onGenerate}
                disabled={!hasModel || isGenerating}
                className="gap-2"
              >
                <Sparkles className="w-4 h-4" />
                {isGenerating ? t('summary.emptyState.generating') : error ? t('summary.emptyState.retry') : t('summary.emptyState.generate')}
              </Button>
            </div>
          </TooltipTrigger>
          {!hasModel && (
            <TooltipContent>
              <p>{t('summary.emptyState.selectModelHint')}</p>
            </TooltipContent>
          )}
        </Tooltip>
      </TooltipProvider>

      {!hasModel && (
        <p className="text-xs text-warning mt-3">
          {t('summary.emptyState.selectModelHint')}
        </p>
      )}
    </motion.div>
  );
}
