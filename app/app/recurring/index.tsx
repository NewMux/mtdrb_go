/** Everything billed on a schedule, the next to come first. */

import React, { useCallback } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { listRecurring } from '@/features/recurring';
import { useT } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import { Body, Button, EmptyState, Section, Spacer, T } from '@/ui/components';
import { RecurringRow } from '@/ui/recurring';
import { space } from '@/ui/theme';

export default function RecurringScreen() {
  const { sync, syncNow } = useApp();
  const { t } = useT();
  const router = useRouter();
  const items = useQuery((db) => listRecurring(db), []);
  useFocusEffect(useCallback(() => { items.reload(); }, [items.reload]));
  const add = () => router.push({ pathname: '/client/pick', params: { next: 'recurring' } });

  const rows = items.data ?? [];
  return (
    <Body refreshing={sync.running} onRefresh={() => { void syncNow(); }}>
      {items.data && rows.length === 0 ? (
        <EmptyState icon="repeat" title={t('recurring.none')} message={t('recurring.noneBody')} action={t('recurring.add')} onAction={add} />
      ) : (
        <>
          <Section>{rows.map((r, i) => <RecurringRow key={r.id} item={r} first={i === 0} />)}</Section>
          <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
            <Button label={t('recurring.add')} icon="plus" variant="tinted" full onPress={add} />
            <T variant="footnote" tone="label2" align="center">{t('recurring.shareNote')}</T>
          </View>
        </>
      )}
      <Spacer />
    </Body>
  );
}
