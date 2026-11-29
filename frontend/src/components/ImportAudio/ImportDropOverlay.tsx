import React from 'react';
import { useTranslation } from 'react-i18next';
import { Upload } from 'lucide-react';
import { getAudioFormatsDisplayList } from '@/constants/audioFormats';

interface ImportDropOverlayProps {
  visible: boolean;
}

export function ImportDropOverlay({ visible }: ImportDropOverlayProps) {
  const { t } = useTranslation();

  if (!visible) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm
                 flex items-center justify-center pointer-events-none
                 transition-opacity duration-200"
    >
      <div className="border-2 border-dashed border-primary rounded-2xl
                      p-12 text-center bg-primary/30 shadow-2xl
                      transform scale-100 transition-transform">
        <Upload className="h-16 w-16 text-primary-foreground mx-auto mb-4" />
        <p className="text-xl font-medium text-white">{t('importAudio.dropOverlay')}</p>
        <p className="text-sm text-primary-foreground/80 mt-2">{getAudioFormatsDisplayList()}</p>
      </div>
    </div>
  );
}
