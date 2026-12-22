/**
 * Insights: who may be drifting away, and what the practice's own records say.
 *
 * All of it is worked out on this device except what each client *earned* the
 * practice, which only the ledger knows. With signal that is what shows;
 * without it, the money collected from each client does, and says so.
 */

import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import type { Schema } from '@/api/conformance';
import { atRisk, mayLeave, practiceInsights, type PracticeInsights, type Risk } from '@/features/retention';
import { useT, type I18n, type TKey } from '@/i18n';
import { DEMO, useApp, useQuery, useRemote } from '@/state/app';
import { ShareRow } from '@/ui/business';
import { BarChart } from '@/ui/charts';
import { Avatar, Body, Card, EmptyState, ListRow, Section, Segmented, Spacer, Stat, StatGrid, T } from '@/ui/components';
import { money } from '@/ui/format';
import { space } from '@/ui/theme';

const MONTHS = ['3', '6', '12'] as const;
/** A screenful; the rest wait behind "Show All". */
const FIRST = 6;

function reason({ t }: I18n, r: Risk): string {
  switch (r.kind) {
    case 'inactive': return t('insights.risk.inactive', { count: r.days });
    case 'falling_attendance': return t('insights.risk.falling', { recent: r.recent, previous: r.previous });
    case 'pack_expiring': return r.days === 0 ? t('insights.risk.expiringToday') : t('insights.risk.expiring', { count: r.days });
    case 'low_credits': return r.credits <= 0 ? t('insights.risk.out') : t('insights.risk.low', { count: r.credits });
  }
}

export default function InsightsScreen() {
  const [months, setMonths] = useState<(typeof MONTHS)[number]>('6');
  const { sync, syncNow } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const [all, setAll] = useState(false);

  const risks = useQuery((db) => atRisk(db), []);
  const figures = useQuery((db) => practiceInsights(db, Number(months)), [months]);
  useFocusEffect(useCallback(() => { risks.reload(); figures.reload(); }, [risks.reload, figures.reload]));

  // By name, with those who may be leaving before those who only need a new pack.
  const at = [...(risks.data ?? [])].sort((a, b) => Number(mayLeave(b)) - Number(mayLeave(a)));
  const f = figures.data;
  const nothing = f !== null && f !== undefined && f.lifetime.clients === 0 && f.busiest.length === 0 && f.collected.length === 0;

  return (
    <Body refreshing={sync.running} onRefresh={() => { void syncNow(); }}>
      {risks.data && at.length === 0 ? (
        nothing ? null : <EmptyState icon="checkCircle" hue="green" title={t('insights.nobody')} message={t('insights.nobodyBody')} />
      ) : (
        <Section title={t('insights.atRisk')} footer={t('insights.atRiskNote')}>
          {(all ? at : at.slice(0, FIRST)).map((c, i) => (
            <ListRow key={c.id} first={i === 0} leading={<Avatar name={c.name} size={36} />} title={c.name} subtitleLines={4}
              subtitle={c.reasons.map((r) => reason(i18n, r)).join(' · ')}
              onPress={() => router.push({ pathname: '/client/[id]', params: { id: c.id } })} />
          ))}
          {!all && at.length > FIRST ? (
            <ListRow title={t('insights.showAll', { count: at.length })} titleTone="tint" accessory="none" onPress={() => setAll(true)} />
          ) : null}
        </Section>
      )}

      {nothing ? (
        <EmptyState icon="trend" title={t('insights.empty')} message={t('insights.emptyBody')} />
      ) : f ? (
        <>
          <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
            <Segmented options={MONTHS.map((value) => ({ value, label: t('insights.months', { count: Number(value) }) }))} value={months} onChange={setMonths} />
          </View>
          <Figures figures={f} />
          <Money key={months} months={months} figures={f} />
        </>
      ) : null}
      <Spacer />
    </Body>
  );
}

function Figures({ figures: f }: { figures: PracticeInsights }) {
  const i18n = useT();
  const { t, number, date, time } = i18n;
  const percent = (r: number | null) => (r === null ? '—' : number(Math.round(r * 100)));
  const marked = f.attendance.completed + f.attendance.noShows + f.attendance.lateCancels;
  return (
    <>
      <Section title={t('insights.retention')} plain>
        <Card>
          {f.retention.rate === null ? <T variant="subhead" tone="label2">{t('insights.retentionNone')}</T> : (
            <>
              <T variant="metric">{`${percent(f.retention.rate)}%`}</T>
              <T variant="subhead">{t('insights.retentionBody')}</T>
              <T variant="footnote" tone="label2">
                {t('insights.retentionOf', { returned: f.retention.returned, of: f.retention.of })}
              </T>
            </>
          )}
          <Spacer size={space.lg} />
          <T variant="footnote" weight="600" tone="label2">{t('insights.perMonth')}</T>
          <BarChart hue="tint" data={f.months.map((m) => ({ label: date(m.month, 'monthShort'), value: m.clients }))} format={(v) => t('counts.clients', { count: v })} />
        </Card>
      </Section>

      <Section title={t('insights.numbers')} plain>
        {/* The grid brings its own margins, as a section does; only one is wanted. */}
        <View style={{ marginHorizontal: -space.lg }}><StatGrid>
          <Stat icon="closeCircle" hue="red" label={t('insights.noShow')} value={percent(f.attendance.noShowRate)}
            unit={f.attendance.noShowRate === null ? undefined : '%'} footnote={marked > 0 ? t('insights.ofMarked', { count: marked }) : undefined} />
          <Stat icon="clock" hue="orange" label={t('insights.lateCancel')} value={percent(f.attendance.lateCancelRate)}
            unit={f.attendance.lateCancelRate === null ? undefined : '%'} footnote={marked > 0 ? t('insights.ofMarked', { count: marked }) : undefined} />
          <Stat icon="hourglass" hue="indigo" label={t('insights.lifetime')}
            value={f.lifetime.averageDays === null ? '—' : t('counts.days', { count: f.lifetime.averageDays })}
            footnote={f.lifetime.clients > 0 ? t('insights.lifetimeNote', { count: f.lifetime.clients }) : undefined} />
        </StatGrid></View>
      </Section>

      {f.busiest.length > 0 ? (
        <Section title={t('insights.busiest')} footer={t('insights.busiestNote')}>
          {f.busiest.slice(0, 5).map((h, i) => (
            <ListRow key={`${h.weekday}-${h.hour}`} first={i === 0} accessory="none"
              title={t('insights.hour', { day: t(`weekdays.${h.weekday}` as TKey), time: time(new Date(2023, 0, 1, h.hour)) })}
              value={t('counts.sessions', { count: h.sessions })} valueTone="label" />
          ))}
        </Section>
      ) : null}
    </>
  );
}

/** Money per client: earned from the server's books, or collected from this device's. */
function Money({ months, figures }: { months: string; figures: PracticeInsights }) {
  const { account } = useApp();
  const { t } = useT();
  const remote = useRemote<Schema<'Insights'> | null>((api) => api.get<Schema<'Insights'>>(`/v1/insights?months=${months}`), null);
  const earned = remote.data?.revenue;
  const currency = remote.data?.currency ?? account?.currency ?? 'EUR';
  if (!earned && remote.loading) return null;

  const rows = earned
    ? earned.clients.map((c) => ({ id: c.client_id, name: c.client_name, minor: c.revenue_minor }))
    : figures.collected.map((c) => ({ id: c.clientId, name: c.name, minor: c.minor }));
  const total = earned ? earned.total_minor : rows.reduce((n, r) => n + r.minor, 0);
  const each = earned ? earned.per_client_minor : rows.length > 0 ? Math.floor(total / rows.length) : null;
  const shown = rows.slice(0, 8);
  // Whatever the rows do not say, so that they add up to the reports' total.
  const rest = total - shown.reduce((n, r) => n + r.minor, 0);
  return (
    <Section title={t(earned ? 'insights.earned' : 'insights.collected')}
      footer={t(earned ? 'insights.earnedNote' : DEMO ? 'insights.collectedDemo' : 'insights.collectedNote')}>
      {rows.length === 0 && rest === 0 ? <ListRow first title={t('insights.noMoney')} titleTone="label2" accessory="none" /> : (
        <>
          {each !== null ? <ListRow first title={money(total, currency)} subtitle={t('insights.perClient', { amount: money(each, currency) })} accessory="none" /> : null}
          {shown.map((r) => <ShareRow key={r.id} label={r.name} minor={r.minor} of={total} currency={currency} hue={earned ? 'tint' : 'green'} />)}
          {rest !== 0 ? <ShareRow label={t('insights.others')} minor={rest} of={total} currency={currency} hue="gray" /> : null}
          <Spacer size={space.sm} />
        </>
      )}
    </Section>
  );
}
