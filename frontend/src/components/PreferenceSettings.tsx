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
import { FolderOpen } from "lucide-react"
import { invoke } from "@tauri-apps/api/core"
import { toast } from "sonner"
import { useConfig, NotificationSettings } from "@/contexts/ConfigContext"
import { AppLanguageSelector } from "./AppLanguageSelector"
import {
  ComputeMode,
  loadComputeMode,
  loadShowWindowOnStart,
  saveComputeMode,
  saveShowWindowOnStart,
} from "@/lib/app-launch";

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

  const handleOpenFolder = async (folderType: 'database' | 'models' | 'recordings') => {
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
    <div className="space-y-6">
      {/* Interface language */}
      <AppLanguageSelector />

      {/* Application Section (app launch settings tickets 01–04). The third
          row is the «режим вычислений» control (UI title «Аппаратное
          ускорение»): ticket 03 moved it here from the Transcription tab and
          ticket 04 moved its storage to the `compute_mode` key of
          preferences.json, written only through the launch bridge. */}
      <div className="bg-card rounded-lg border border-border p-6 shadow-sm">
        <h3 className="text-lg font-semibold text-foreground mb-4">{t('settings.general.application.title')}</h3>
        <div className="flex items-center justify-between">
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
      </div>

      {/* Notifications Section */}
      <div className="bg-card rounded-lg border border-border p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-semibold text-foreground mb-2">{t('settings.general.notifications.title')}</h3>
            <p className="text-sm text-muted-foreground">{t('settings.general.notifications.description')}</p>
          </div>
          <Switch checked={notificationsEnabledValue} onCheckedChange={setNotificationsEnabled} />
        </div>
      </div>

      {/* Data Storage Locations Section */}
      <div className="bg-card rounded-lg border border-border p-6 shadow-sm">
        <h3 className="text-lg font-semibold text-foreground mb-4">{t('settings.general.storage.title')}</h3>
        <p className="text-sm text-muted-foreground mb-6">
          {t('settings.general.storage.description')}
        </p>

        <div className="space-y-4">
          {/* Database Location */}
          {/* <div className="p-4 border rounded-lg bg-gray-50">
            <div className="font-medium mb-2">Database</div>
            <div className="text-sm text-gray-600 mb-3 break-all font-mono text-xs">
              {storageLocations?.database || 'Loading...'}
            </div>
            <button
              onClick={() => handleOpenFolder('database')}
              className="flex items-center gap-2 px-3 py-2 text-sm border border-gray-300 rounded-md hover:bg-gray-100 transition-colors"
            >
              <FolderOpen className="w-4 h-4" />
              Open Folder
            </button>
          </div> */}

          {/* Recordings Location */}
          <div className="p-4 border rounded-lg bg-muted">
            <div className="font-medium mb-2">{t('settings.general.storage.recordings')}</div>
            <div className="text-sm text-muted-foreground mb-3 break-all font-mono text-xs">
              {storageLocations?.recordings || t('common.loading')}
            </div>
            <button
              onClick={() => handleOpenFolder('recordings')}
              className="flex items-center gap-2 px-3 py-2 text-sm border border-input rounded-md hover:bg-background transition-colors"
            >
              <FolderOpen className="w-4 h-4" />
              {t('common.openFolder')}
            </button>
          </div>
        </div>

        <div className="mt-4 p-3 bg-primary/10 dark:bg-[#3994BC26] rounded-md">
          <p className="text-xs text-primary dark:text-blue-200">
            <strong>{t('settings.general.storage.noteStrong')}</strong> {t('settings.general.storage.note')}
          </p>
        </div>
      </div>
    </div>
  )
}
