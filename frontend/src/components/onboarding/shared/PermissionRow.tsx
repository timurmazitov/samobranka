import React from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import type { PermissionRowProps } from '@/types/onboarding';

export function PermissionRow({ icon, title, description, status, isPending = false, onAction }: PermissionRowProps) {
  const { t } = useTranslation();
  const isAuthorized = status === 'authorized';
  const isDenied = status === 'denied';
  const isChecking = isPending;

  const getButtonText = () => {
    if (isChecking) return t('onboarding.permissionRow.checking');
    if (isDenied) return t('onboarding.permissionRow.openSettings');
    return t('onboarding.permissionRow.enable');
  };

  return (
    <div
      className={cn(
        'flex items-center justify-between rounded-2xl border px-6 py-5',
        'transition-all duration-200',
        isAuthorized ? 'border-foreground bg-muted dark:border-gray-200 dark:bg-muted' : isDenied ? 'border-destructive/40 bg-destructive/10 dark:border-red-900 dark:bg-red-950/50' : 'bg-card border-border'
      )}
    >
      {/* Left side: Icon + Info */}
      <div className="flex items-center gap-3 flex-1 min-w-0">
        {/* Icon */}
        <div
          className={cn(
            'flex size-10 items-center justify-center rounded-full flex-shrink-0',
            isAuthorized ? 'bg-muted dark:bg-gray-700' : isDenied ? 'bg-destructive/15 dark:bg-red-900/50' : 'bg-muted dark:bg-muted'
          )}
        >
          <div className={cn(isAuthorized ? 'text-foreground dark:text-gray-100' : isDenied ? 'text-destructive' : 'text-muted-foreground dark:text-neutral-400')}>{icon}</div>
        </div>

        {/* Title + Description */}
        <div className="min-w-0 flex-1">
          <div className="font-medium truncate text-foreground">{title}</div>
          <div className="text-sm text-muted-foreground">
            {isAuthorized ? (
              <span className="text-success flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {t('onboarding.permissionRow.accessGranted')}
              </span>
            ) : isDenied ? (
              <span className="text-destructive flex items-center gap-1">
                <XCircle className="w-3.5 h-3.5" />
                {t('onboarding.permissionRow.accessDenied')}
              </span>
            ) : (
              <span>{description}</span>
            )}
          </div>
        </div>
      </div>

      {/* Right side: Action button or checkmark */}
      <div className="flex items-center gap-2 flex-shrink-0 ml-3">
        {!isAuthorized && (
          <Button
            variant={isDenied ? "destructive" : "outline"}
            size="sm"
            onClick={onAction}
            disabled={isChecking}
            className="min-w-[100px]"
          >
            {isChecking && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {getButtonText()}
          </Button>
        )}
        {isAuthorized && (
          <div className="flex size-8 items-center justify-center rounded-full bg-success/15 dark:bg-green-950">
            <CheckCircle2 className="w-4 h-4 text-success" />
          </div>
        )}
      </div>
    </div>
  );
}
