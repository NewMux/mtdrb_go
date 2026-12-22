/** The kinds of session the practice books. */

import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';

import { allSessionTypes, archiveSessionType, type SessionTypeRow } from '@/features/settings';
import { useT } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Banner, Body, Button, ListRow, Section } from '@/ui/components';
import { space, useTheme } from '@/ui/theme';

export default function SessionTypesScreen() {
  const { db, touch, syncNow } = useApp();
  const { t, number } = useT();
  const router = useRouter();
  const types = useQuery((d) => allSessionTypes(d), []).data ?? [];
  const attempt = useAttempt();
  const [error, setError] = useState<string | null>(null);

  const line = (type: SessionTypeRow) => [
    t('sessionTypes.minutes', { count: type.durationMinutes }),
    t('sessionTypes.upTo', { count: type.capacity }),
    type.creditCost === 0 ? t('sessionTypes.free') : `${t('sessionTypes.creditCost')}: ${number(type.creditCost)}`,
  ].join(' · ');

  const restore = (type: SessionTypeRow) => attempt(async () => {
    if (!db) return;
    setError(await archiveSessionType(db, type.id, false) === 'name_taken' ? t('sessionTypes.exists') : null);
    touch();
    void syncNow();
  });

  const inUse = types.filter((x) => !x.archived);
  const archived = types.filter((x) => x.archived);
  return (
    <Body>
      {error ? <Banner tone="red" message={error} style={{ marginHorizontal: space.lg }} /> : null}
      <Section footer={t('sessionTypes.intro')}>
        {inUse.map((type, i) => (
          <ListRow key={type.id} first={i === 0} leading={<Swatch colour={type.colour} />} title={type.name} subtitle={line(type)}
            onPress={() => router.push({ pathname: '/settings/session-type', params: { id: type.id } })} />
        ))}
        <ListRow first={inUse.length === 0} icon="plus" hue="tint" title={t('sessionTypes.add')} titleTone="tint" accessory="none" onPress={() => router.push('/settings/session-type')} />
      </Section>
      {archived.length > 0 ? (
        <Section title={t('sessionTypes.archived')}>
          {archived.map((type, i) => (
            <ListRow key={type.id} first={i === 0} leading={<Swatch colour={type.colour} />} title={type.name} titleTone="label2"
              trailing={<Button label={t('sessionTypes.offer')} size="small" variant="gray" onPress={() => { void restore(type); }} />} accessory="none"
              accessibilityLabel={t('sessionTypes.restore', { name: type.name })} />
          ))}
        </Section>
      ) : null}
    </Body>
  );
}

function Swatch({ colour }: { colour: string | null }) {
  const { c } = useTheme();
  return <View style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: colour ?? c.tint }} />;
}
