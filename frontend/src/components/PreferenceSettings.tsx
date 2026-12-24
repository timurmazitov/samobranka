"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Switch } from "./ui/switch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip"
import { FolderOpen } from "lucide-react"
import { invoke } from "@tauri-apps/api/core"
import { toast } from "sonner"
import { useConfig, NotificationSettings } from "@/contexts/ConfigContext"
import { AppLanguageSelector } from "./AppLanguageSelector"
import { ThemeSelector } from "./ThemeSelector"
import {
  ComputeMode,
  loadComputeMode,
  loadShowWindowOnStart,
  saveComputeMode,
  saveShowWindowOnStart,
} from "@/lib/app-launch";

/**
 * One row of the «Расположение данных» card: the folder label, the live path
 * (truncated with an ellipsis and repeated in a tooltip so long Windows paths
 * stay readable), and the «Открыть папку» button on the same line.
 */
function StorageLocationRow({
  label,
  path,
  testId,
  onOpen,
}: {
  label: string;
  path: string | undefined;
  testId: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const resolved = path || t('common.loading');
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="font-medium text-foreground">{label}</p>
        <Tooltip>
          <TooltipTrigger asChild>
            <p
              data-testid={`${testId}-path`}
              className="truncate text-sm text-muted-foreground font-mono text-xs cursor-default"
            >
              {resolved}
            </p>
          </TooltipTrigger>
          <TooltipContent className="max-w-md break-all font-mono text-xs">
            {resolved}
          </TooltipContent>
        </Tooltip>
      </div>
      <button
        type="button"
        data-testid={`${testId}-open`}
        onClick={onOpen}
        className="flex shrink-0 items-center gap-2 px-3 py-2 text-sm border border-input rounded-md hover:bg-background transition-colors"
      >
        <FolderOpen className="w-4 h-4" />
        {t('common.openFolder')}
      </button>
    </div>
  );
}

/**
 * One row of the «Приложение» card backed by `preferences.json` through the
 * launch bridge (app launch settings tickets 02/04): reads the stored value
 * when the settings open and writes changes optimistically — the control
 * mirrors the choice immediately, and a store-write failure reverts to the
 * stored value and surfaces a localized error toast. Shared by
 * «Показывать окно при запуске» and «Аппаратное ускорение»; the autostart
 * row deliberately does NOT use it (its source of truth is the OS
 * registration through the autostart plugin, not the store).
 */
function useStoredPreference<T>(
  load: () => Promise<T>,
  save: (value: T) => Promise<void>,
  fallback: T,
  saveErrorText: string,
): readonly [T, (next: T) => Promise<void>] {
  const [value, setValue] = useState<T>(fallback);
  // Mirrors `value` for the async save path: the revert on failure returns
  // to the value that was on screen when the write started, exactly like the
  // per-row handlers this hook replaced.
  const valueRef = useRef(value);
  const setValueTracked = useCallback((next: T) => {
    valueRef.current = next;
    setValue(next);
  }, []);

  // Read the stored choice when the settings open (Rust/the engines apply it
  // on the next start/run; the control always mirrors the store).
  useEffect(() => {
    let cancelled = false;
    load()
      .then((stored) => {
        if (!cancelled) setValueTracked(stored);
      })
      .catch((error) => {
        console.error('Failed to read stored preference:', error);
      });
    return () => { cancelled = true; };
  }, [load, setValueTracked]);

  const update = useCallback(
    async (next: T) => {
      // Apply immediately (no Save button); on a store-write failure revert
      // to the stored value and surface a localized error toast.
      const previous = valueRef.current;
      setValueTracked(next);
      try {
        await save(next);
      } catch (error) {
        console.error('Failed to save stored preference:', error);
        setValueTracked(previous);
        toast.error(saveErrorText, {
          description: error instanceof Error ? error.message : String(error),
          duration: 4000,
        });
      }
    },
    [save, saveErrorText, setValueTracked],
  );

  return [value, update] as const;
}

export function PreferenceSettings() {
  const { t } = useTranslation();
  const {
    notificationSettings,
    storageLocations,
    isLoadingPreferences,
    loadPreferences,
    updateNotificationSettings,
  } = useConfig();

  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean | null>(null);
  const [isInitialLoad, setIsInitialLoad] = useState(true);
  const [previousNotificationsEnabled, setPreviousNotificationsEnabled] = useState<boolean | null>(null);
  // App launch settings ticket 01: the «Приложение» card's autostart switch.
  // The OS registration (the autostart plugin's state) is the source of
  // truth — it is re-read on every open, so a manual switch-off in the
  // system settings shows as off here.
  const [autostartEnabled, setAutostartEnabled] = useState(false);
  // App launch settings tickets 02/04: «Показывать окно при запуске» and
  // «режим вычислений» (UI title «Аппаратное ускорение») — stored in
  // preferences.json under `show_window_on_start` / `compute_mode` (defaults
  // on / 'auto', written only through the launch bridge; the old
  // transcript-config `transcribeBackend` value is simply ignored — no
  // migration).
  const [showWindowOnStart, updateShowWindowOnStart] = useStoredPreference(
    loadShowWindowOnStart,
    saveShowWindowOnStart,
    true,
    t('settings.general.application.showWindow.saveError'),
  );
  const [computeMode, updateComputeMode] = useStoredPreference(
    loadComputeMode,
    saveComputeMode,
    'auto' as ComputeMode,
    t('settings.general.application.hardwareAcceleration.saveError'),
  );

  useEffect(() => {
    loadPreferences();
  }, [loadPreferences]);

  // Read the real OS registration when the settings open (no local mirror in
  // preferences.json — the plugin registration is the only source of truth).
  useEffect(() => {
    let cancelled = false;
    invoke<boolean>('api_get_autostart_enabled')
      .then((enabled) => {
        if (!cancelled) setAutostartEnabled(enabled);
      })
      .catch((error) => {
        console.error('Failed to read autostart registration:', error);
      });
    return () => { cancelled = true; };
  }, []);

  const handleAutostartToggle = async (enabled: boolean) => {
    // Apply immediately (no Save button); on a registration failure revert to
    // the previous state and surface a localized warning toast.
    setAutostartEnabled(enabled);
    try {
      await invoke(enabled ? 'api_enable_autostart' : 'api_disable_autostart');
    } catch (error) {
      console.error('Failed to update autostart registration:', error);
      setAutostartEnabled(!enabled);
      toast.warning(
        t(enabled
          ? 'settings.general.application.autostart.enableError'
          : 'settings.general.application.autostart.disableError'),
        { description: error instanceof Error ? error.message : String(error), duration: 4000 },
      );
    }
  };

  // Update notificationsEnabled when notificationSettings are loaded from global state
  useEffect(() => {
    if (notificationSettings) {
      // Notification enabled means both started and stopped notifications are enabled
      const enabled =
        notificationSettings.notification_preferences.show_recording_started &&
        notificationSettings.notification_preferences.show_recording_stopped;
      setNotificationsEnabled(enabled);
      if (isInitialLoad) {
        setPreviousNotificationsEnabled(enabled);
        setIsInitialLoad(false);
      }
    } else if (!isLoadingPreferences) {
      // If not loading and no settings, use default
      setNotificationsEnabled(true);
      if (isInitialLoad) {
        setPreviousNotificationsEnabled(true);
        setIsInitialLoad(false);
      }
    }
  }, [notificationSettings, isLoadingPreferences, isInitialLoad])

  useEffect(() => {
    // Skip update on initial load or if value hasn't actually changed
    if (isInitialLoad || notificationsEnabled === null || notificationsEnabled === previousNotificationsEnabled) return;
    if (!notificationSettings) return;

    const handleUpdateNotificationSettings = async () => {
      console.log("Updating notification settings to:", notificationsEnabled);

      try {
        // Update the notification preferences
        const updatedSettings: NotificationSettings = {
          ...notificationSettings,
          notification_preferences: {
            ...notificationSettings.notification_preferences,
            show_recording_started: notificationsEnabled,
            show_recording_stopped: notificationsEnabled,
          }
        };

        console.log("Calling updateNotificationSettings with:", updatedSettings);
        await updateNotificationSettings(updatedSettings);
        setPreviousNotificationsEnabled(notificationsEnabled);
        console.log("Successfully updated notification settings to:", notificationsEnabled);
      } catch (error) {
        console.error('Failed to update notification settings:', error);
      }
    };

    handleUpdateNotificationSettings();
  }, [notificationsEnabled, notificationSettings, isInitialLoad, previousNotificationsEnabled, updateNotificationSettings])

  const handleOpenFolder = async (folderType: 'database' | 'models' | 'recordings' | 'logs') => {
    try {
      switch (folderType) {
        case 'database':
          await invoke('open_database_folder');
          break;
        case 'models':
          await invoke('open_models_folder');
          break;
        case 'recordings':
          await invoke('open_recordings_folder');
          break;
        case 'logs':
          await invoke('open_logs_folder');
          break;
      }
    } catch (error) {
      console.error(`Failed to open ${folderType} folder:`, error);
    }
  };

  // Show loading only if we're actually loading and don't have cached data
  if (isLoadingPreferences && !notificationSettings && !storageLocations) {
    return <div className="max-w-2xl mx-auto p-6">{t('settings.general.loading')}</div>
  }

  // Show loading if notificationsEnabled hasn't been determined yet
  if (notificationsEnabled === null && !isLoadingPreferences) {
    return <div className="max-w-2xl mx-auto p-6">{t('settings.general.loading')}</div>
  }

  // Ensure we have a boolean value for the Switch component
  const notificationsEnabledValue = notificationsEnabled ?? false;

  return (
    <TooltipProvider>
      <div className="space-y-6">
        {/* Application Section (app launch settings tickets 01–04; the app
            settings redesign moved the theme and interface-language pickers
            in as the first two rows and the notifications switch in as the
            last row). The «режим вычислений» control (UI title «Аппаратное
            ускорение») is a middle row: ticket 03 moved it here from the
            Transcription tab and ticket 04 moved its storage to the
            `compute_mode` key of preferences.json, written only through the
            launch bridge. */}
        <div className="bg-card rounded-lg border border-border p-6 shadow-sm">
          <h3 className="text-lg font-semibold text-foreground mb-4">{t('settings.general.application.title')}</h3>
          {/* Interface theme — first row of the card. */}
          <ThemeSelector />
          {/* Interface language — second row. */}
          <AppLanguageSelector className="mt-4 pt-4 border-t border-border" />
          <div className="flex items-center justify-between mt-4 pt-4 border-t border-border">
            <div>
              <p className="font-medium text-foreground">{t('settings.general.application.autostart.label')}</p>
              <p className="text-sm text-muted-foreground">{t('settings.general.application.autostart.description')}</p>
            </div>
            <Switch
              data-testid="autostart-switch"
              checked={autostartEnabled}
              onCheckedChange={handleAutostartToggle}
            />
          </div>
          <div className="flex items-center justify-between mt-4 pt-4 border-t border-border">
            <div>
              <p className="font-medium text-foreground">{t('settings.general.application.showWindow.label')}</p>
              <p className="text-sm text-muted-foreground">{t('settings.general.application.showWindow.description')}</p>
            </div>
            <Switch
              data-testid="show-window-switch"
              checked={showWindowOnStart}
              onCheckedChange={(enabled) => { void updateShowWindowOnStart(enabled); }}
            />
          </div>
          <div className="flex items-center justify-between gap-6 mt-4 pt-4 border-t border-border">
            <div>
              <p className="font-medium text-foreground">{t('settings.general.application.hardwareAcceleration.label')}</p>
              <p className="text-sm text-muted-foreground">
                {t('settings.general.application.hardwareAcceleration.description')}
              </p>
            </div>
            <Select
              value={computeMode}
              onValueChange={(value) => {
                void updateComputeMode(value as ComputeMode);
              }}
            >
              <SelectTrigger className="w-56" data-testid="compute-mode-select">
                <SelectValue placeholder={t('settings.general.application.hardwareAcceleration.label')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">{t('settings.general.application.hardwareAcceleration.auto')}</SelectItem>
                <SelectItem value="vulkan">{t('settings.general.application.hardwareAcceleration.vulkan')}</SelectItem>
                <SelectItem value="cpu">{t('settings.general.application.hardwareAcceleration.cpu')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {/* Notifications — last row of the card. */}
          <div className="flex items-center justify-between mt-4 pt-4 border-t border-border">
            <div>
              <p className="font-medium text-foreground">{t('settings.general.notifications.title')}</p>
              <p className="text-sm text-muted-foreground">{t('settings.general.notifications.description')}</p>
            </div>
            <Switch checked={notificationsEnabledValue} onCheckedChange={setNotificationsEnabled} />
          </div>
        </div>

        {/* Data Storage Locations Section — one row per folder, each with the
            live path and its «Открыть папку» button on the same line. The
            explanatory paragraphs were dropped by the app settings redesign. */}
        <div className="bg-card rounded-lg border border-border p-6 shadow-sm">
          <h3 className="text-lg font-semibold text-foreground mb-4">{t('settings.general.storage.title')}</h3>
          <div className="space-y-4">
            <StorageLocationRow
              label={t('settings.general.storage.recordings')}
              path={storageLocations?.recordings}
              testId="storage-recordings"
              onOpen={() => { void handleOpenFolder('recordings'); }}
            />
            <StorageLocationRow
              label={t('settings.general.storage.models')}
              path={storageLocations?.modelsRoot}
              testId="storage-models"
              onOpen={() => { void handleOpenFolder('models'); }}
            />
            <StorageLocationRow
              label={t('settings.general.storage.logs')}
              path={storageLocations?.logs}
              testId="storage-logs"
              onOpen={() => { void handleOpenFolder('logs'); }}
            />
          </div>
        </div>
      </div>
    </TooltipProvider>
  )
}
