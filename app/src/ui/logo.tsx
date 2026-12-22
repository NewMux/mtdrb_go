/** The practice's logo, in its settings: what it is now, another, or none. */

import React, { useState } from 'react';
import { Image, View } from 'react-native';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import { ImageError, putImage } from '@/features/media';
import { setLogo } from '@/features/settings';
import { useT } from '@/i18n';
import { pickImage } from '@/lib/pick-image';
import { DEMO, useApp } from '@/state/app';
import { Banner, Card, Button, HStack, Section, T, tap, VStack } from './components';
import { Icon } from './icon';
import { useMediaSource } from './photo';
import { radius, space, useTheme } from './theme';

export function LogoSection({ mediaId, canEdit }: { mediaId: string | null; canEdit: boolean }) {
  const { db, api, touch } = useApp();
  const { c } = useTheme();
  const i18n = useT();
  const { t } = i18n;
  const source = useMediaSource(mediaId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (work: () => Promise<string | null | undefined>) => {
    if (!db) return;
    if (DEMO) { setProblem(t('settings.demoNote')); return; }
    setProblem(null);
    setBusy(true);
    try {
      const next = await work();
      if (next === undefined) return;
      await setLogo(db, api, next);
      tap('success');
      touch();
    } catch (cause) {
      setProblem(cause instanceof NetworkError ? t('business.logoOffline')
        : cause instanceof ImageError ? t(cause.problem === 'type' ? 'business.logoType' : cause.problem === 'size' ? 'business.logoSize' : 'business.logoFailed')
          : describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };
  const choose = () => run(async () => {
    const image = await pickImage('library');
    return image === null || image === 'denied' ? undefined : putImage(api, 'logo', image);
  });

  return (
    <Section title={t('business.logo')} footer={t('business.logoHint')} plain>
      <Card>
        <HStack gap={space.lg}>
          {/* White whatever the theme: an invoice is, and a logo made for paper can vanish on black. */}
          <View accessible accessibilityRole="image" accessibilityLabel={t('business.logo')}
            style={{ width: 72, height: 72, borderRadius: radius.md, backgroundColor: mediaId ? '#FFFFFF' : c.fill2, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
            {mediaId && source.state === 'ready'
              ? <Image source={{ uri: source.uri }} resizeMode="contain" style={{ width: 64, height: 64 }} />
              : <Icon name={mediaId && source.state === 'offline' ? 'offline' : 'photo'} size={24} color={mediaId ? '#6B7280' : c.label2} />}
          </View>
          <VStack gap={space.sm} style={{ flex: 1 }}>
            {mediaId && source.state === 'offline' ? <T variant="footnote" tone="label2">{t('photos.offline')}</T> : null}
            {canEdit ? <Button label={t(mediaId ? 'business.logoReplace' : 'business.logoAdd')} size="medium" full busy={busy} onPress={() => { void choose(); }} /> : null}
            {canEdit && mediaId ? <Button label={t('business.logoRemove')} size="medium" variant="plain" hue="red" full disabled={busy} onPress={() => { void run(async () => null); }} /> : null}
          </VStack>
        </HStack>
        {problem ? <Banner tone={DEMO ? 'gray' : 'red'} message={problem} style={{ marginTop: space.md }} /> : null}
      </Card>
    </Section>
  );
}
