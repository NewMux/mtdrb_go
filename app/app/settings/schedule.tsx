/** When the practice can be booked: its week, its hours, the gap between sessions. */

import React, { useState } from 'react';
import { View } from 'react-native';

import type { SettingsPatch } from '@/api/account';
import type { PracticeProfile } from '@/features/settings';
import { cleanHours, weekOrder, type Interval } from '@/features/working-hours';
import { useT, type TKey } from '@/i18n';
import { Button, FieldRow, HStack, IconButton, Section, Segmented, Stepper, T, ToggleRow } from '@/ui/components';
import { PracticePage, SaveBar, useSaveSettings } from '@/ui/settings';
import { space } from '@/ui/theme';

/** The days a working week starts on, in the places the app is sold. */
const WEEK_STARTS = ['6', '0', '1'] as const;
const FULL_DAY: Interval = ['06:00', '20:00'];
const MAX_BUFFER = 240;

export default function ScheduleScreen() {
  return <PracticePage>{(start, _, canEdit) => <ScheduleForm start={start} canEdit={canEdit} />}</PracticePage>;
}

function ScheduleForm({ start, canEdit }: { start: PracticeProfile; canEdit: boolean }) {
  const { t } = useT();
  const form = useSaveSettings();
  const [weekStart, setWeekStart] = useState(start.weekStart);
  const [hours, setHours] = useState(() => start.workingHours as Record<string, Interval[]>);
  const [buffer, setBuffer] = useState(start.bufferMinutes);

  const checked = cleanHours(hours);
  // Only what changed, so two devices changing different things (one of them
  // offline) do not undo each other.
  const patch: SettingsPatch = {};
  if (weekStart !== start.weekStart) patch.week_start = weekStart;
  if (buffer !== start.bufferMinutes) patch.buffer_minutes = buffer;
  if (checked.ok && JSON.stringify(hours) !== JSON.stringify(start.workingHours)) patch.working_hours = checked.hours;

  const setDay = (day: string, intervals: Interval[]) => {
    const next = { ...hours };
    if (intervals.length > 0) next[day] = intervals; else delete next[day];
    setHours(next);
  };

  return (
    <>
      <Section title={t('business.weekStart')} plain>
        <Segmented
          options={WEEK_STARTS.map((day) => ({ value: day, label: t(`weekdays.${day}` as TKey) }))}
          value={String(weekStart) as (typeof WEEK_STARTS)[number]}
          onChange={(day) => setWeekStart(Number(day))}
        />
      </Section>

      <Section title={t('business.hours')} footer={t('business.hoursFormat')}>
        {weekOrder(weekStart).map((day, i) => {
          const intervals = hours[day] ?? [];
          return (
            <View key={day}>
              <ToggleRow
                first={i === 0}
                title={t(`weekdays.${day}` as TKey)}
                subtitle={intervals.length > 0 ? undefined : t('business.dayOff')}
                value={intervals.length > 0}
                onChange={(on) => setDay(day, on ? [FULL_DAY] : [])}
              />
              {intervals.map((interval, n) => {
                const change = (next: Interval) => setDay(day, intervals.map((x, k) => (k === n ? next : x)));
                return (
                  <HStack key={n} gap={0}>
                    <View style={{ flex: 1 }}>
                      <FieldRow label={t('business.from')} compact value={interval[0]} keyboardType="numbers-and-punctuation" autoCapitalize="none" onChangeText={(v) => change([v, interval[1]])} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <FieldRow label={t('business.to')} compact value={interval[1]} keyboardType="numbers-and-punctuation" autoCapitalize="none" onChangeText={(v) => change([interval[0], v])} />
                    </View>
                    {intervals.length > 1 ? (
                      <View style={{ paddingRight: space.md }}>
                        <IconButton icon="close" variant="gray" size={34} label={`${t('business.removeHours')}: ${t(`weekdays.${day}` as TKey)} ${interval[0]}`} onPress={() => setDay(day, intervals.filter((_x, k) => k !== n))} />
                      </View>
                    ) : null}
                  </HStack>
                );
              })}
              {intervals.length === 1 ? (
                <View style={{ alignItems: 'flex-start', paddingLeft: space.xs }}>
                  <Button label={t('business.addShift')} icon="plus" variant="plain" size="small"
                    onPress={() => setDay(day, [...intervals, secondShift(intervals[0]!)])} />
                </View>
              ) : null}
            </View>
          );
        })}
      </Section>
      {!checked.ok ? (
        <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>
          {t('business.hoursInvalid', { day: t(`weekdays.${checked.day}` as TKey) })}
        </T>
      ) : null}

      <Section title={t('business.buffer')} footer={t('business.bufferHint')} plain>
        <Stepper label={t('business.buffer')} value={buffer} step={5} onChange={(v) => setBuffer(Math.min(v, MAX_BUFFER))} format={(v) => t('business.bufferValue', { count: v })} />
      </Section>

      <SaveBar form={form} hidden={!canEdit} disabled={!checked.ok || Object.keys(patch).length === 0} onSave={() => { void form.save(patch); }} />
    </>
  );
}

/** A second shift to start from: after the first, or before one that runs late. */
function secondShift([from, to]: Interval): Interval {
  if (to < '20:00') return [to < '16:00' ? '16:00' : to, '21:00'];
  return from > '06:00' ? ['05:00', from] : ['20:00', '22:00'];
}
