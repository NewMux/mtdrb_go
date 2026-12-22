/**
 * A client's month, before it is sent to them.
 *
 * The preview is the page: attendance, training, records, goals and
 * measurements as they stood at the end of the month. Measurements can be
 * left out, and the goals that would give them away go with them.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';

import { clientDetail } from '@/features/queries';
import {
  defaultReportMonth, firstName, goalLine, isEmptyReport, MAX_MESSAGE, measureChange, measureName, progressReport,
  shareReport, stepMonth, volumeText, type ReportOptions,
} from '@/features/shares';
import { formatValue } from '@/features/goals';
import { useT } from '@/i18n';
import { localDay } from '@/lib/day';
import { useApp, useQuery } from '@/state/app';
import {
  Body, EmptyState, Field, HStack, IconButton, ListRow, ProgressBar, Section, T, ToggleRow, VStack,
} from '@/ui/components';
import { RecordRows, ShareActions } from '@/ui/shares';
import { space, useTheme } from '@/ui/theme';

export default function ReportScreen() {
  const params = useLocalSearchParams<{ client: string }>();
  const { prefs } = useApp();
  const { c } = useTheme();
  const i18n = useT();
  const { t, date, number } = i18n;
  const [month, setMonth] = useState(() => defaultReportMonth());
  const [message, setMessage] = useState('');
  const [includeMeasurements, setIncludeMeasurements] = useState(true);

  const options: ReportOptions = {
    month, message, includeMeasurements, units: prefs.units,
  };
  const client = useQuery((d) => clientDetail(d, params.client), [params.client]);
  const page = useQuery((d) => progressReport(d, params.client, { ...options, message: '' }),
    [params.client, month, includeMeasurements, prefs.units]);

  // The one on screen may still be last month's while the next is worked out.
  const report = page.data?.from === month ? page.data : null;
  const name = firstName(client.data?.fullName ?? '');
  const isLatest = month >= stepMonth(localDay(), 0);
  const empty = report !== null && isEmptyReport(report);

  return (
    <>
      <Stack.Screen options={{ title: t('shares.reportTitle') }} />
      <Body keyboard>
        <HStack justify="space-between" style={{ paddingHorizontal: space.lg }}>
          <IconButton icon="chevronLeft" size={44} label={t('shares.previousMonth')} variant="gray" onPress={() => setMonth(stepMonth(month, -1))} />
          <VStack align="center" gap={0} style={{ flex: 1 }}>
            <T variant="headline">{date(month, 'month')}</T>
            {report && !report.complete ? <T variant="footnote" tone="label2">{t('reports.toDate')}</T> : null}
          </VStack>
          {isLatest
            ? <View style={{ width: 44 }} />
            : <IconButton icon="chevronRight" size={44} label={t('shares.nextMonth')} variant="gray" onPress={() => setMonth(stepMonth(month, 1))} />}
        </HStack>

        {empty ? <EmptyState icon="calendar" title={t('shares.reportEmpty')} message={t('shares.reportEmptyBody', { name })} /> : null}

        {report && !empty ? (
          <Section plain footer={t('shares.reportHint', { name })}>
            <Field label={t('shares.message')} value={message} placeholder={t('shares.reportPlaceholder')} multiline
              onChangeText={(v) => setMessage(v.slice(0, MAX_MESSAGE))} />
          </Section>
        ) : null}
        {report ? (
          <Section footer={t('shares.measurementsHint')}>
            <ToggleRow first icon="scale" hue="purple" title={t('shares.includeMeasurements')}
              value={includeMeasurements} onChange={setIncludeMeasurements} />
          </Section>
        ) : null}

        {report && !empty ? (
          <>
            <Section title={t('shares.training')}>
              <ListRow first icon="calendar" hue="pink" title={t('shares.attended')} valueTone="label"
                value={report.attendance.counted === 0 ? '—'
                  : t('shares.ofCount', { done: number(report.attendance.attended), total: number(report.attendance.counted) })} />
              <ListRow icon="strength" hue="orange" title={t('shares.workouts')} value={number(report.training.workouts)} valueTone="label" />
              {report.training.sets > 0 ? (
                <ListRow icon="check" hue="green" title={t('shares.workingSets')} value={number(report.training.sets)} valueTone="label" />
              ) : null}
              {report.training.volume_grams > 0 ? (
                <ListRow icon="scale" hue="tint" title={t('shares.totalLifted')} value={volumeText(report.training.volume_grams, report.units, i18n)} valueTone="label" />
              ) : null}
            </Section>
            <RecordRows records={report.records} units={report.units} />

            {report.goals.length ? (
              <Section title={t('goals.title')}>
                {report.goals.map((g, i) => (
                  <View key={i} style={[{ padding: space.lg, gap: space.sm }, i > 0 && { borderTopWidth: 0.5, borderTopColor: c.separator }]}>
                    <HStack justify="space-between" gap={space.md}>
                      <T variant="body" weight="600" style={{ flex: 1 }}>{g.title}</T>
                      {g.percent !== null ? <T variant="subhead" tone="label2">{number(g.percent)}%</T> : null}
                    </HStack>
                    {g.percent !== null ? <ProgressBar value={g.percent / 100} hue={g.percent === 100 ? 'green' : 'indigo'} /> : null}
                    <T variant="footnote" tone="label2">{goalLine(g, report.units, i18n)}</T>
                  </View>
                ))}
              </Section>
            ) : null}

            {report.measurements.length ? (
              <Section title={t('shares.measurements')}>
                {report.measurements.map((m, i) => (
                  <ListRow key={`${m.metric}${m.site ?? ''}`} first={i === 0} title={measureName(m, i18n)}
                    subtitle={m.from !== null && m.from_on
                      ? t('shares.since', { value: formatValue(m.metric, m.from, { units: report.units }), date: date(m.from_on, 'short') })
                      : t('shares.firstReading')}
                    value={[formatValue(m.metric, m.to, { units: report.units }), measureChange(m, report.units, i18n)].filter(Boolean).join(' · ')}
                    valueTone="label" />
                ))}
              </Section>
            ) : null}

            <ShareActions
              label={t('shares.sendReport')}
              phone={client.data?.phone ?? null}
              version={JSON.stringify([month, message.trim(), includeMeasurements, options.units])}
              mint={(api) => shareReport(api, params.client, options)}
              message={(url) => t('shares.reportMessage', { name, month: date(month, 'month'), url })}
            />
          </>
        ) : null}
      </Body>
    </>
  );
}
