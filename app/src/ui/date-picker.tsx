/**
 * A row holding a date, which opens into a month to tap one in.
 *
 * Built here rather than with the platform's wheel because the wheel has no
 * web version, and because the dates asked for — when it was paid, when it is
 * due — are nearly always near the one already showing.
 */

import React, { useState } from 'react';
import { Pressable, View } from 'react-native';

import { addLocalDays, localDay, monthGrid, parseDay } from '@/lib/day';
import { practiceProfile } from '@/features/settings';
import { useT } from '@/i18n';
import { useQuery } from '@/state/app';
import { HStack, IconButton, ListRow, T, tap } from './components';
import { radius, space, TOUCH, useTheme } from './theme';

export function DateRow({ label, value, onChange, first, min, max, none }: {
  label: string;
  /** YYYY-MM-DD, or null for no date. */
  value: string | null;
  onChange: (day: string | null) => void;
  first?: boolean;
  min?: string;
  max?: string;
  /** What having no date means ("Never"). Without it a date is required. */
  none?: string;
}) {
  const { t, date } = useT();
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const weekStart = useQuery((db) => practiceProfile(db), []).data?.weekStart ?? 1;
  const [shown, setShown] = useState(() => parseDay(value ?? localDay()));

  const toggle = () => { setShown(parseDay(value ?? localDay())); setOpen(!open); };
  const step = (n: number) => setShown(new Date(shown.getFullYear(), shown.getMonth() + n, 1));
  const today = localDay();
  const weekdays = Array.from({ length: 7 }, (_, i) => date(addLocalDays(new Date(2023, 0, 1), weekStart + i), 'weekday'));

  return (
    <View>
      <ListRow first={first} title={label} value={value ? date(value, 'dayMonth') : none ?? ''} valueTone={open ? 'tint' : 'label2'}
        accessory="none" onPress={toggle} accessibilityLabel={`${label}: ${value ? date(value, 'dayMonth') : none ?? ''}`} />
      {open ? (
        <View style={{ paddingHorizontal: space.md, paddingBottom: space.md }}>
          <HStack justify="space-between">
            <IconButton icon="chevronLeft" label={t('picker.prevMonth')} variant="gray" size={36} onPress={() => step(-1)} />
            <T variant="headline">{date(shown, 'month')}</T>
            <IconButton icon="chevronRight" label={t('picker.nextMonth')} variant="gray" size={36} onPress={() => step(1)} />
          </HStack>
          <HStack>
            {weekdays.map((d) => <T key={d} variant="caption2" tone="label2" weight="600" align="center" style={{ flex: 1 }}>{d}</T>)}
          </HStack>
          {monthGrid(shown.getFullYear(), shown.getMonth(), weekStart).map((week, r) => (
            <HStack key={r}>
              {week.map((day, i) => {
                if (!day) return <View key={i} style={{ flex: 1, height: TOUCH }} />;
                const on = day === value;
                const off = (min !== undefined && day < min) || (max !== undefined && day > max);
                return (
                  <Pressable
                    key={day} disabled={off} accessibilityRole="button"
                    accessibilityLabel={date(day, 'long')} accessibilityState={{ selected: on, disabled: off }}
                    onPress={() => { tap('select'); onChange(day); setOpen(false); }}
                    style={{ flex: 1, height: TOUCH, alignItems: 'center', justifyContent: 'center' }}
                  >
                    <View style={{
                      width: 38, height: 38, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center',
                      backgroundColor: on ? c.tint : 'transparent',
                    }}>
                      <T variant="body" weight={on || day === today ? '700' : '400'}
                        tone={on ? 'onTint' : off ? 'label3' : day === today ? 'tint' : 'label'}>{parseDay(day).getDate()}</T>
                    </View>
                  </Pressable>
                );
              })}
            </HStack>
          ))}
          {none !== undefined && value ? (
            <Pressable accessibilityRole="button" onPress={() => { onChange(null); setOpen(false); }}
              style={{ minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' }}>
              <T variant="body" tone="tint">{none}</T>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
