/** One kind of session: its length, size, cost and colour. */

import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { describeError } from '@/api/describe';
import {
  allSessionTypes, archiveSessionType, saveSessionType, SESSION_COLOURS, sessionTypeNameTaken, type SessionTypeRow,
} from '@/features/settings';
import { useT, type TKey } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import { Banner, Body, Button, FieldRow, Section, Stepper, tap } from '@/ui/components';
import { Icon } from '@/ui/icon';
import { ActionSheet } from '@/ui/sheet';
import { radius, space, TOUCH, useTheme } from '@/ui/theme';

/** The server's limits. */
const MAX_MINUTES = 600;
const MAX_CLIENTS = 50;

export default function SessionTypeScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const types = useQuery((db) => allSessionTypes(db), []).data;
  if (!types) return <Body><View /></Body>;
  return <TypeForm type={types.find((x) => x.id === id)} types={types} />;
}

function TypeForm({ type, types }: { type?: SessionTypeRow; types: SessionTypeRow[] }) {
  const { db, touch, syncNow } = useApp();
  const i18n = useT();
  const { t, number } = i18n;
  const { c } = useTheme();
  const router = useRouter();

  const [name, setName] = useState(type?.name ?? '');
  const [minutes, setMinutes] = useState(type?.durationMinutes ?? 60);
  const [capacity, setCapacity] = useState(type?.capacity ?? 1);
  const [cost, setCost] = useState(type?.creditCost ?? 1);
  // A new type starts in a colour the calendar is not using yet.
  const [colour, setColour] = useState<string | null>(() => type?.colour
    ?? SESSION_COLOURS.find((x) => !types.some((y) => !y.archived && y.colour === x.value))?.value ?? SESSION_COLOURS[0].value);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finish = () => { tap('success'); touch(); void syncNow(); router.back(); };
  const attempt = async (work: () => Promise<string | null>) => {
    try {
      const problem = await work();
      if (problem) setError(problem); else finish();
    } catch (cause) {
      setError(describeError(cause, i18n));
    }
  };

  const save = () => attempt(async () => {
    if (sessionTypeNameTaken(types, name, type?.id)) return t('sessionTypes.exists');
    await saveSessionType(db!, { id: type?.id, name, durationMinutes: minutes, capacity, creditCost: cost, colour });
    return null;
  });
  const stop = () => attempt(async () => (
    await archiveSessionType(db!, type!.id, true) === 'last' ? t('sessionTypes.last') : null
  ));

  return (
    <>
      <Stack.Screen options={{ title: type ? t('sessionTypes.edit') : t('sessionTypes.new') }} />
      <Body keyboard>
        <Section>
          <FieldRow first label={t('sessionTypes.name')} value={name} onChangeText={(v) => { setName(v); setError(null); }} placeholder={t('sessionTypes.namePlaceholder')} autoCapitalize="words" />
        </Section>

        <Section plain footer={type ? t('sessionTypes.keepTimes') : undefined}>
          <Stepper label={t('sessionTypes.duration')} value={minutes} step={5} min={5} onChange={(v) => setMinutes(Math.min(v, MAX_MINUTES))} format={(v) => t('sessionTypes.minutes', { count: v })} />
        </Section>
        <Section plain footer={t('sessionTypes.capacityHint')}>
          <Stepper label={t('sessionTypes.capacity')} value={capacity} min={1} onChange={(v) => setCapacity(Math.min(v, MAX_CLIENTS))} format={(v) => number(v)} />
        </Section>
        <Section plain footer={t('sessionTypes.creditHint')}>
          <Stepper label={t('sessionTypes.creditCost')} value={cost} onChange={(v) => setCost(Math.min(v, 100))} format={(v) => (v === 0 ? t('sessionTypes.free') : number(v))} />
        </Section>

        <Section title={t('sessionTypes.colour')} plain>
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, padding: space.md, borderRadius: radius.lg, backgroundColor: c.surface }}>
            {SESSION_COLOURS.map((x) => (
              <Pressable
                key={x.key}
                accessibilityRole="radio"
                accessibilityState={{ checked: colour === x.value }}
                accessibilityLabel={t(`sessionTypes.colours.${x.key}` as TKey)}
                onPress={() => { tap('select'); setColour(x.value); }}
                style={{ width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2, backgroundColor: x.value, alignItems: 'center', justifyContent: 'center' }}
              >
                {colour === x.value ? <Icon name="check" size={20} color="#FFFFFF" weight="bold" /> : null}
              </Pressable>
            ))}
          </View>
        </Section>

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
          {error ? <Banner tone="red" message={error} /> : null}
          <Button label={t('sessionTypes.save')} variant="filled" full disabled={name.trim() === ''} onPress={() => { void save(); }} />
          {type && !type.archived ? <Button label={t('sessionTypes.archive')} variant="destructive" full onPress={() => setStopping(true)} /> : null}
        </View>
      </Body>
      <ActionSheet
        visible={stopping}
        title={type ? t('sessionTypes.archiveTitle', { name: type.name }) : undefined}
        message={t('sessionTypes.archiveBody')}
        onClose={() => setStopping(false)}
        actions={[{ label: t('sessionTypes.archive'), icon: 'archive', destructive: true, onPress: () => { void stop(); } }]}
      />
    </>
  );
}
