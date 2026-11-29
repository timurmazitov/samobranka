'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Database, AlertCircle, Loader2, CheckCircle2 } from 'lucide-react';
import i18n, { type AppLanguageCode } from '@/i18n';
import { formatMegabytes } from '@/lib/format-locale';

interface HomebrewDatabaseDetectorProps {
  onImportSuccess: () => void;
  onDecline: () => void;
}

// Homebrew paths differ between Intel and Apple Silicon Macs
const HOMEBREW_PATHS = [
  '/opt/homebrew/var/meetily/meeting_minutes.db',  // Apple Silicon (M1/M2/M3)
  '/usr/local/var/meetily/meeting_minutes.db',      // Intel Macs
];

export function HomebrewDatabaseDetector({ onImportSuccess, onDecline }: HomebrewDatabaseDetectorProps) {
  const { t } = useTranslation();
  const language = i18n.language as AppLanguageCode;
  const [isChecking, setIsChecking] = useState(true);
  const [isImporting, setIsImporting] = useState(false);
  const [homebrewDbExists, setHomebrewDbExists] = useState(false);
  const [dbSize, setDbSize] = useState<number>(0);
  const [detectedPath, setDetectedPath] = useState<string>('');
  const [isDismissed, setIsDismissed] = useState(false);

  useEffect(() => {
    checkHomebrewDatabase();
  }, []);

  const checkHomebrewDatabase = async () => {
    try {
      setIsChecking(true);

      // Check all possible Homebrew locations
      for (const path of HOMEBREW_PATHS) {
        const result = await invoke<{ exists: boolean; size: number } | null>('check_homebrew_database', {
          path,
        });

        if (result && result.exists && result.size > 0) {
          setHomebrewDbExists(true);
          setDbSize(result.size);
          setDetectedPath(path);
          break; // Stop checking once we find a valid database
        }
      }
    } catch (error) {
      console.error('Error checking homebrew database:', error);
      // Silently fail - this is just auto-detection
    } finally {
      setIsChecking(false);
    }
  };

  const handleYes = async () => {
    try {
      setIsImporting(true);

      await invoke('import_and_initialize_database', {
        legacyDbPath: detectedPath,
      });

      toast.success(t('dialogs.legacyDb.importedReloading'));

      // Wait 1 second for user to see success, then reload window to refresh all data
      setTimeout(() => {
        window.location.reload();
      }, 1000);
    } catch (error) {
      console.error('Error importing database:', error);
      toast.error(t('dialogs.legacyDb.importFailed', { reason: String(error) }));
      setIsImporting(false);
    }
  };

  const handleNo = () => {
    setIsDismissed(true);
    onDecline();
  };

  if (isChecking || !homebrewDbExists || isDismissed) {
    return null;
  }

  const formatFileSize = (bytes: number): string => {
    return formatMegabytes(bytes / (1024 * 1024), language);
  };

  return (
    <div className="mb-4 p-4 bg-primary/10 border-2 border-primary/30 rounded-lg">
      <div className="flex items-start gap-3">
        <Database className="h-6 w-6 text-primary mt-0.5 flex-shrink-0" />
        <div className="flex-1">
          <div className="flex items-center gap-2 mb-1">
            <AlertCircle className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold text-primary">
              {t('dialogs.legacyDb.homebrew.title')}
            </h3>
          </div>
          <p className="text-sm text-primary mb-2">
            {t('dialogs.legacyDb.homebrew.description')}
          </p>
          <div className="bg-background/60 rounded p-2 mb-3">
            <p className="text-xs text-primary font-mono break-all">
              {detectedPath}
            </p>
            <p className="text-xs text-primary mt-1">
              {t('dialogs.legacyDb.size', { size: formatFileSize(dbSize) })}
            </p>
          </div>
          <p className="text-sm text-primary mb-3">
            {t('dialogs.legacyDb.homebrew.question')}
          </p>
          
          {/* Yes/No Buttons */}
          <div className="flex gap-2">
            <button
              onClick={handleYes}
              disabled={isImporting}
              className="flex-1 flex items-center justify-center gap-2 px-4 py-2 bg-success text-white rounded-lg hover:bg-success/90 disabled:bg-muted disabled:cursor-not-allowed transition-colors"
            >
              {isImporting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{t('dialogs.legacyDb.importing')}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{t('dialogs.legacyDb.homebrew.confirm')}</span>
                </>
              )}
            </button>
            
            <button
              onClick={handleNo}
              disabled={isImporting}
              className="flex-1 px-4 py-2 border-2 border-primary/30 text-primary rounded-lg hover:bg-primary/20 disabled:bg-muted disabled:cursor-not-allowed transition-colors"
            >
              {t('dialogs.legacyDb.homebrew.decline')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

