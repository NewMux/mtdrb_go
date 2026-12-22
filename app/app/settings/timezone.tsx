/** Choosing the practice's time zone by city. */

import React, { useMemo, useState } from 'react';
import { View } from 'react-native';

import type { PracticeProfile } from '@/features/settings';
import { searchZones, zoneCity, zoneOffset, zoneRegion } from '@/features/timezones';
import { ltr, useT } from '@/i18n';
import { deviceTimeZone } from '@/lib/locale';
import { Banner, EmptyState, ListRow, SearchField, Section } from '@/ui/components';
import { PracticePage, useSaveSettings } from '@/ui/settings';
import { space } from '@/ui/theme';

export default function TimezoneScreen() {
  return <PracticePage>{(_, live) => <ZoneList practice={live} />}</PracticePage>;
}

function ZoneList({ practice }: { practice: PracticeProfile }) {
  const { t } = useT();
  const form = useSaveSettings();
  const [query, setQuery] = useState('');
  const device = deviceTimeZone();
  const zones = useMemo(() => searchZones(query, [practice.timezone, device]), [query, practice.timezone, device]);

  return (
    <>
      <View style={{ paddingHorizontal: space.lg, gap: space.md }}>
        <SearchField value={query} onChangeText={setQuery} placeholder={t('business.timezoneSearch')} />
        {form.note ? <Banner message={form.note.message} tone={form.note.tone} /> : null}
      </View>
      <Section footer={t('business.timezoneHint')}>
        {zones.length === 0 ? <EmptyState icon="globe" title={t('business.timezoneNone')} /> : null}
        {zones.map((zone, i) => (
          <ListRow
            key={zone}
            first={i === 0}
            title={zoneCity(zone)}
            subtitle={zone === device ? t('business.timezoneDevice') : zoneRegion(zone)}
            value={ltr(zoneOffset(zone))}
            accessory={zone === practice.timezone ? 'check' : 'none'}
            onPress={() => { if (!form.busy) void form.save({ timezone: zone }); }}
          />
        ))}
      </Section>
    </>
  );
}
