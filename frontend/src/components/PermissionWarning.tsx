import React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Mic, Speaker, RefreshCw } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { invoke } from '@tauri-apps/api/core';
import { useIsLinux } from '@/hooks/usePlatform';

interface PermissionWarningProps {
  hasMicrophone: boolean;
  hasSystemAudio: boolean;
  onRecheck: () => void;
  isRechecking?: boolean;
}

export function PermissionWarning({
  hasMicrophone,
  hasSystemAudio,
  onRecheck,
  isRechecking = false
}: PermissionWarningProps) {
  const { t } = useTranslation();
  const isLinux = useIsLinux();

  // Don't show on Linux - permission handling is not needed
  if (isLinux) {
    return null;
  }

  // Don't show if both permissions are granted
  if (hasMicrophone && hasSystemAudio) {
    return null;
  }

  const isMacOS = navigator.userAgent.includes('Mac');

  const openMicrophoneSettings = async () => {
    if (isMacOS) {
      try {
        await invoke('open_system_settings', { preferencePane: 'Privacy_Microphone' });
      } catch (error) {
        console.error('Failed to open microphone settings:', error);
      }
    }
  };

  const openScreenRecordingSettings = async () => {
    if (isMacOS) {
      try {
        await invoke('open_system_settings', { preferencePane: 'Privacy_ScreenCapture' });
      } catch (error) {
        console.error('Failed to open screen recording settings:', error);
      }
    }
  };

  return (
    <div className="max-w-md mb-4 space-y-3">
      {/* Combined Permission Warning - Show when either permission is missing */}
      {(!hasMicrophone || !hasSystemAudio) && (
        <Alert variant="destructive" className="border-amber-400 bg-amber-50 dark:border-amber-500/50 dark:bg-amber-950/40">
          <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-500" />
          <AlertTitle className="text-amber-900 font-semibold dark:text-amber-200">
            <div className="flex items-center gap-2">
              {!hasMicrophone && <Mic className="h-4 w-4" />}
              {!hasSystemAudio && <Speaker className="h-4 w-4" />}
              {!hasMicrophone && !hasSystemAudio ? t('warnings.permissions.bothTitle') : !hasMicrophone ? t('warnings.permissions.microphoneTitle') : t('warnings.permissions.systemAudioTitle')}
            </div>
          </AlertTitle>
          {/* Action Buttons */}
          <div className="mt-4 flex flex-wrap gap-2">
            {isMacOS && !hasMicrophone && (
              <button
                onClick={openMicrophoneSettings}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-warning hover:bg-warning/90 rounded-md transition-colors"
              >
                <Mic className="h-4 w-4" />
                {t('warnings.permissions.openMicrophoneSettings')}
              </button>
            )}
            {isMacOS && !hasSystemAudio && (
              <button
                onClick={openScreenRecordingSettings}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-primary hover:bg-primary/90 rounded-md transition-colors"
              >
                <Speaker className="h-4 w-4" />
                {t('warnings.permissions.openScreenRecordingSettings')}
              </button>
            )}
            <button
              onClick={onRecheck}
              disabled={isRechecking}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-amber-900 bg-amber-100 hover:bg-amber-200 rounded-md transition-colors disabled:opacity-50 dark:text-amber-100 dark:bg-amber-900 dark:hover:bg-amber-800"
            >
              <RefreshCw className={`h-4 w-4 ${isRechecking ? 'animate-spin' : ''}`} />
              {t('warnings.permissions.recheck')}
            </button>
          </div>
          <AlertDescription className="text-amber-800 mt-2 dark:text-amber-300">
            {/* Microphone Warning */}
            {!hasMicrophone && (
              <>
                <p className="mb-3">
                  {t('warnings.permissions.microphoneDescription')}
                </p>
                <div className="space-y-2 text-sm mb-4">
                  <p className="font-medium">{t('warnings.permissions.microphoneCheckTitle')}</p>
                  <ul className="list-disc list-inside ml-2 space-y-1">
                    <li>{t('warnings.permissions.microphoneCheckConnected')}</li>
                    <li>{t('warnings.permissions.microphoneCheckPermission')}</li>
                    <li>{t('warnings.permissions.microphoneCheckBusy')}</li>
                  </ul>
                </div>
              </>
            )}

            {/* System Audio Warning */}
            {!hasSystemAudio && (
              <>
                <p className="mb-3">
                  {hasMicrophone
                    ? t('warnings.permissions.systemAudioDescriptionWithMicrophone')
                    : t('warnings.permissions.systemAudioDescription')}
                </p>
                {isMacOS && (
                  <div className="space-y-2 text-sm mb-4">
                    <p className="font-medium">{t('warnings.permissions.macOSEnableTitle')}</p>
                    <ul className="list-disc list-inside ml-2 space-y-1">
                      <li>{t('warnings.permissions.macOSInstallVirtualDevice')}</li>
                      <li>{t('warnings.permissions.macOSGrantScreenRecording')}</li>
                      <li>{t('warnings.permissions.macOSConfigureRouting')}</li>
                    </ul>
                  </div>
                )}
              </>
            )}


          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
