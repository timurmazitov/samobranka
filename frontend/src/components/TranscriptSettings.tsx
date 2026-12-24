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
     * Persist a model selection.
     *
     * The command used to take the shared compute mode («режим вычислений»)
     * too; since app launch settings ticket 04 the mode lives in
     * preferences.json (`compute_mode`, written only by the «Приложение»
     * card's bridge), so the model save carries just the provider/model
     * pair — and can no longer reset the mode on its way.
     */
    const saveTranscribeCppSelection = async (config: {
        provider: string;
        model: string;
        apiKey: null;
    }) => {
        await invoke('api_save_transcript_config', config);
    };

    return (
        <div>
            <div>
                <div className="space-y-4 pb-6">
                    {/*
                     * The shared compute-mode («режим вычислений») control
                     * lived here until app launch settings ticket 03 moved it
                     * to the «Приложение» card on the General tab
                     * (PreferenceSettings); ticket 04 moved its storage to
                     * the `compute_mode` key of preferences.json, so the
                     * model save below can neither reset nor lose the mode.
                     * Only the model tables remain.
                     */}
                    <div>
                        <Label className="block text-sm font-medium text-foreground">
                            {t('settingsTranscription.model')}
                        </Label>
                        <div className="mt-3">
                            <TranscribeCppModelManager
                                selectedModel={transcriptModelConfig.model}
                                onModelSelect={handleTranscribeCppModelSelect}
                                saveSelection={saveTranscribeCppSelection}
                                autoSave={true}
                            />
                        </div>
                    </div>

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
