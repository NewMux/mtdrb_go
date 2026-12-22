/** Choosing the app's language, where a trainer looks for it: Settings, and the first page. */

import React, { useState } from 'react';
import { View } from 'react-native';

import { useT } from '@/i18n';
import type { LanguagePreference } from '@/i18n/language';
import { useApp } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Button, Section, Segmented } from './components';
import { ActionSheet } from './sheet';
import { space } from './theme';

/**
 * The phone's language, English or Arabic, each named in itself so that
 * someone who cannot read the current one can still find theirs.
 *
 * Asks first only when the app has to restart: on a phone the layout is
 * settled as the app starts (src/lib/direction).
 */
export function LanguageSection() {
  const { prefs, languageRestarts, setLanguage } = useApp();
  const { t } = useT();
  const attempt = useAttempt();
  const [asking, setAsking] = useState<LanguagePreference | null>(null);
  return (
    <Section title={t('settings.languageTitle')} footer={t('settings.languageHint')}>
      <View style={{ padding: space.lg }}>
        <Segmented
          options={[
            { value: 'system', label: t('prefs.system') },
            { value: 'en', label: t('prefs.english') },
            { value: 'ar', label: t('prefs.arabic') },
          ] as const}
          value={prefs.language}
          onChange={(next) => { if (languageRestarts(next)) setAsking(next); else void attempt(() => setLanguage(next)); }}
        />
      </View>
      <ActionSheet
        visible={asking !== null}
        title={t('settings.languageTitle')}
        message={t('settings.languageRestart')}
        onClose={() => setAsking(null)}
        actions={[{ label: t('settings.languageRestartAction'), icon: 'globe', onPress: () => { if (asking) void attempt(() => setLanguage(asking)); } }]}
      />
    </Section>
  );
}

/** The other language, in its own words. For a page with nothing on it to lose. */
export function LanguageSwitch() {
  const { setLanguage } = useApp();
  const { t, locale } = useT();
  const attempt = useAttempt();
  const other = locale === 'ar' ? 'en' : 'ar';
  return (
    <Button
      label={t(other === 'ar' ? 'prefs.arabic' : 'prefs.english')}
      icon="globe"
      size="small"
      onPress={() => { void attempt(() => setLanguage(other)); }}
    />
  );
}
