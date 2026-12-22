/**
 * The create sheet, behind the + in every header.
 *
 * Seven things a trainer starts from nowhere. Big tiles rather than a menu,
 * because this sheet is opened one-handed between clients.
 */

import React from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { emptyProgram, saveProgram } from '@/features/programs';
import { useT } from '@/i18n';
import { useApp } from '@/state/app';
import { useAction } from '@/state/notice';
import { HStack, IconButton, IconTile, T, tap } from '@/ui/components';
import type { IconName } from '@/ui/icon';
import { makeStyles, radius, space, type Hue } from '@/ui/theme';

interface Action { key: 'book' | 'client' | 'workout' | 'sell' | 'payment' | 'expense' | 'program'; icon: IconName; hue: Hue }

const ACTIONS: Action[] = [
  { key: 'book', icon: 'calendar', hue: 'tint' },
  { key: 'client', icon: 'personAdd', hue: 'green' },
  { key: 'workout', icon: 'play', hue: 'orange' },
  { key: 'sell', icon: 'cart', hue: 'purple' },
  { key: 'payment', icon: 'money', hue: 'teal' },
  { key: 'expense', icon: 'receipt', hue: 'red' },
  { key: 'program', icon: 'programs', hue: 'indigo' },
];

export default function QuickScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { db, touch } = useApp();
  const s = useStyles();
  const { t } = useT();
  const { run } = useAction();

  const go = (key: Action['key']) => run(async () => {
    tap();
    // Written before this sheet closes, or there would be nowhere to say it failed.
    const doc = key === 'program' ? emptyProgram() : null;
    if (doc) {
      if (!db) return;
      await saveProgram(db, doc);
      touch();
    }
    router.back();
    switch (key) {
      case 'book': router.push('/session/new'); break;
      case 'client': router.push('/client/new'); break;
      case 'workout': router.push({ pathname: '/client/pick', params: { next: 'workout' } }); break;
      case 'sell': router.push({ pathname: '/client/pick', params: { next: 'sell' } }); break;
      case 'payment': router.push({ pathname: '/business', params: { segment: 'invoices' } }); break;
      case 'expense': router.push('/expense/new'); break;
      case 'program':
        if (doc) router.push({ pathname: '/program/[id]', params: { id: doc.id, fresh: '1' } });
        break;
    }
  });

  return (
    <View style={[s.root, { paddingBottom: insets.bottom + space.lg }]}>
      <HStack justify="space-between" style={s.header}>
        <T variant="title2">{t('titles.create')}</T>
        <IconButton icon="close" label={t('common.close')} variant="gray" size={32} onPress={() => router.back()} />
      </HStack>
      <View style={s.grid}>
        {ACTIONS.map((a) => (
          <Pressable
            key={a.key}
            accessibilityRole="button"
            accessibilityLabel={t(`quick.${a.key}.label`)}
            onPress={() => { void go(a.key); }}
            style={({ pressed }) => [s.tile, pressed && { opacity: 0.7, transform: [{ scale: 0.97 }] }]}
          >
            <IconTile icon={a.icon} hue={a.hue} size={40} />
            <View>
              <T variant="headline">{t(`quick.${a.key}.label`)}</T>
              <T variant="footnote" tone="label2">{t(`quick.${a.key}.detail`)}</T>
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  root: { flex: 1, backgroundColor: c.bg, paddingHorizontal: space.lg },
  header: { paddingTop: space.xl, paddingBottom: space.lg, paddingHorizontal: space.xs },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  tile: {
    flexBasis: '47%', flexGrow: 1, backgroundColor: c.surface, borderRadius: radius.lg,
    padding: space.lg, gap: space.md, minHeight: 112, justifyContent: 'space-between',
  },
}));
