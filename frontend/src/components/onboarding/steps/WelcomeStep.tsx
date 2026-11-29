import React from 'react';
import { useTranslation } from 'react-i18next';
import { Lock, Sparkles, Cpu } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { OnboardingContainer } from '../OnboardingContainer';
import { useOnboarding } from '@/contexts/OnboardingContext';

export function WelcomeStep() {
  const { t } = useTranslation();
  const { goNext } = useOnboarding();

  const features = [
    {
      icon: Lock,
      title: t('onboarding.welcome.features.localData'),
    },
    {
      icon: Sparkles,
      title: t('onboarding.welcome.features.summaries'),
    },
    {
      icon: Cpu,
      title: t('onboarding.welcome.features.offline'),
    },
  ];

  return (
    <OnboardingContainer
      title={t('onboarding.welcome.title')}
      description={t('onboarding.welcome.description')}
      step={1}
      hideProgress={true}
    >
      <div className="flex flex-col items-center space-y-10">
        {/* Divider */}
        <div className="w-16 h-px bg-border dark:bg-gray-700" />

        {/* Features Card */}
        <div className="w-full max-w-md bg-card rounded-lg border border-border shadow-sm p-6 space-y-4">
          {features.map((feature, index) => {
            const Icon = feature.icon;
            return (
              <div key={index} className="flex items-start gap-3">
                <div className="flex-shrink-0 mt-0.5">
                  <div className="w-5 h-5 rounded-full bg-muted flex items-center justify-center">
                    <Icon className="w-3 h-3 text-foreground dark:text-gray-100" />
                  </div>
                </div>
                <p className="text-sm text-foreground dark:text-gray-100 leading-relaxed">{feature.title}</p>
              </div>
            );
          })}
        </div>

        {/* CTA Section */}
        <div className="w-full max-w-xs space-y-3">
          <Button
            onClick={goNext}
            className="w-full h-11 bg-primary hover:bg-primary/90 text-primary-foreground dark:bg-gray-100 dark:hover:bg-gray-200 dark:text-gray-900"
          >
            {t('onboarding.welcome.getStarted')}
          </Button>
          <p className="text-xs text-center text-muted-foreground">{t('onboarding.welcome.duration')}</p>
        </div>
      </div>
    </OnboardingContainer>
  );
}
