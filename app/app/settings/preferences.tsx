/** How the app looks and counts on this device. Kept here, never sent. */

import React from 'react';
import { View } from 'react-native';

import { useT } from '@/i18n';
import { useApp } from '@/state/app';
import { Body, Section, Segmented } from '@/ui/components';
import { LanguageSection } from '@/ui/language';
import { space } from '@/ui/theme';

export default function PreferencesScreen() {
  const { prefs, setPrefs } = useApp();
  const { t } = useT();
  return (
    <Body>
      <LanguageSection />
      <Section title={t('syncScreen.theme')} footer={t('settings.deviceOnly')}>
        <View style={{ padding: space.lg }}>
          <Segmented
            options={(['system', 'light', 'dark'] as const).map((value) => ({ value, label: t(`prefs.${value}`) }))}
            value={prefs.theme}
            onChange={(theme) => setPrefs({ theme })}
          />
        </View>
      </Section>

      <Section title={t('settings.weightUnits')} footer={t('settings.weightUnitsHint')}>
        <View style={{ padding: space.lg }}>
          <Segmented
            options={[{ value: 'kg', label: t('onboarding.units.kg') }, { value: 'lb', label: t('onboarding.units.lb') }] as const}
            value={prefs.units}
            onChange={(units) => setPrefs({ units })}
          />
        </View>
      </Section>

      <Section title={t('settings.rest')} footer={t('settings.restHint')}>
        <View style={{ padding: space.lg }}>
          <Segmented
            options={[
              { value: '60', label: '1:00' }, { value: '90', label: '1:30' },
              { value: '120', label: '2:00' }, { value: '180', label: '3:00' },
            ] as const}
            value={String(prefs.restSeconds) as '60' | '90' | '120' | '180'}
            onChange={(v) => setPrefs({ restSeconds: Number(v) })}
          />
        </View>
      </Section>
    </Body>
  );
}
