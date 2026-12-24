import { invoke } from '@tauri-apps/api/core';
import { Label } from './ui/label';
import { useTranslation } from 'react-i18next';
import { AudioCppModelManager } from './AudioCppModelManager';
import { TranscribeCppModelManager } from './TranscribeCppModelManager';


export interface TranscriptModelProps {
    /**
     * transcribe.cpp is the only local transcription provider; the settings
     * repository soft-migrates the removed `localWhisper`/`parakeet`/`audioCpp`
     * values on read. Cloud providers (deepgram, elevenLabs, groq, openai) are
     * schema-live but have no UI today.
     */
    provider: 'transcribeCpp';
    model: string;
    apiKey?: string | null;
    /**
     * Shared compute mode («режим вычислений») for transcription and speaker
     * diarization: 'auto' | 'vulkan' | 'cpu'. Absent means 'auto' (the
     * backend column's schema default).
     */
    transcribeBackend?: 'auto' | 'vulkan' | 'cpu';
}

export interface TranscriptSettingsProps {
    transcriptModelConfig: TranscriptModelProps;
    setTranscriptModelConfig: (config: TranscriptModelProps) => void;
    onModelSelect?: () => void;
}

export function TranscriptSettings({ transcriptModelConfig, setTranscriptModelConfig, onModelSelect }: TranscriptSettingsProps) {
    const { t } = useTranslation();

    const handleTranscribeCppModelSelect = (modelName: string) => {
        setTranscriptModelConfig({
            ...transcriptModelConfig,
            provider: 'transcribeCpp',
            model: modelName
        });
        // Close modal after selection
        if (onModelSelect) {
            onModelSelect();
        }
    };

    /**
     * Persist a model selection with the current compute mode attached.
     *
     * The manager saves the provider/model pair itself; without the mode in
     * that payload, picking a model would reset the saved «режим вычислений»
     * to its default. Threading it through keeps the mode stable across model
     * changes (the backend treats an absent value as 'auto').
     */
    const saveTranscribeCppSelection = async (config: {
        provider: string;
        model: string;
        apiKey: null;
    }) => {
        await invoke('api_save_transcript_config', {
            ...config,
            transcribeBackend: transcriptModelConfig.transcribeBackend ?? 'auto',
        });
    };

    return (
        <div>
            <div>
                <div className="space-y-4 pb-6">
                    {/*
                     * The shared compute-mode («режим вычислений») control
                     * lived here until app launch settings ticket 03 moved it
                     * to the «Приложение» card on the General tab
                     * (PreferenceSettings). Only the model tables remain;
                     * `saveTranscribeCppSelection` still carries the mode so
                     * picking a model never resets it (its save flow is
                     * ticket 04's).
                     */}
                    <TranscribeCppModelManager
                        selectedModel={transcriptModelConfig.model}
                        onModelSelect={handleTranscribeCppModelSelect}
                        saveSelection={saveTranscribeCppSelection}
                        autoSave={true}
                    />

                    {/*
                     * Speaker diarization is a second stage that runs over a
                     * finished transcript, so its model is offered whatever
                     * engine produced the text. No selection is passed: a
                     * diarization model cannot transcribe.
                     */}
                    <div className="mt-6 border-t border-border pt-4">
                        <Label className="block text-sm font-medium text-foreground">
                            {t('settingsTranscription.diarization.title')}
                        </Label>
                        <p className="mt-1 text-xs text-muted-foreground">
                            {t('settingsTranscription.diarization.description')}
                        </p>
                        <div className="mt-3">
                            <AudioCppModelManager />
                        </div>
                    </div>
                </div>
            </div>
        </div >
    )
}
