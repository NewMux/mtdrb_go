/**
 * The books, read back.
 *
 * Every figure is worked out by the server from the ledger when the screen
 * opens, so a phone without signal shows nothing here rather than something
 * old. The charts are the plainest that answer the question: bars from zero
 * for six months, and shares of a total for where the money went.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import {
  EXPORTS, fetchExport, fetchReport, periodAt, quarterOf, reportFromDevice, type ExportKind, type Period, type PeriodUnit, type Report,
} from '@/features/reports';
import { useT, type I18n, type TKey } from '@/i18n';
import { shareTextFile } from '@/lib/share-file';
import { DEMO, useApp } from '@/state/app';
import { categoryLabel, instrumentLabel, ShareRow } from '@/ui/business';
import { BarChart } from '@/ui/charts';
import {
  Banner, Body, Card, EmptyState, HStack, IconButton, ListRow, Section, Segmented, Spacer, T, VStack,
} from '@/ui/components';
import { money } from '@/ui/format';
import type { IconName } from '@/ui/icon';
import { space, useTheme, type Hue } from '@/ui/theme';

const UNITS: PeriodUnit[] = ['month', 'quarter', 'year'];
const SERIES = ['earned', 'spent', 'collected'] as const;
const SERIES_HUE: Record<(typeof SERIES)[number], Hue> = { earned: 'tint', spent: 'orange', collected: 'green' };
const FILE_ICON: Record<ExportKind, IconName> = {
  journal: 'list', invoices: 'invoice', payments: 'money', expenses: 'receipt', sessions: 'calendar',
};

function periodName(unit: PeriodUnit, period: Period, { t, date }: I18n): string {
  const year = period.from.slice(0, 4);
  if (unit === 'month') return date(period.from, 'month');
  return unit === 'year' ? year : t('reports.quarterName', { quarter: quarterOf(period), year });
}

/** The report for a period: from the server, or from the demo's own rows. */
function useReport(period: Period) {
  const { api, db, revision } = useApp();
  const [answer, setAnswer] = useState<{ of: string; report: Report } | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const { from, to } = period;
  // Kept with the period it answers: while the next one loads, the last one's
  // figures under the new name would be wrong.
  const report = answer?.of === `${from}/${to}` ? answer.report : null;

  useEffect(() => {
    if (!db) return;
    let cancelled = false;
    setLoading(true);
    const wanted = { from, to, current: false };
    (DEMO ? reportFromDevice(db, wanted) : fetchReport(api, wanted))
      .then((r) => { if (!cancelled) { setAnswer({ of: `${from}/${to}`, report: r }); setFailure(null); } })
      .catch((cause: unknown) => { if (!cancelled) { setAnswer(null); setFailure(cause); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [api, db, from, to, attempt, revision]);

  return { report, failure, loading, reload: useCallback(() => setAttempt((n) => n + 1), []) };
}

export default function ReportsScreen() {
  const i18n = useT();
  const { t } = i18n;
  const { c } = useTheme();
  const [unit, setUnit] = useState<PeriodUnit>('month');
  const [offset, setOffset] = useState(0);
  const period = periodAt(unit, offset);
  const { report, failure, loading, reload } = useReport(period);

  return (
    <Body refreshing={loading && report !== null} onRefresh={reload}>
      <View style={{ paddingHorizontal: space.lg, gap: space.md }}>
        <Segmented options={UNITS.map((value) => ({ value, label: t(`reports.unit.${value}`) }))} value={unit}
          onChange={(v) => { setUnit(v); setOffset(0); }} />
        <HStack justify="space-between">
          <IconButton icon="chevronLeft" label={t('reports.previous')} variant="gray" onPress={() => setOffset(offset - 1)} />
          <VStack align="center" gap={0} style={{ flex: 1 }}>
            <T variant="headline">{periodName(unit, period, i18n)}</T>
            {period.current ? <T variant="footnote" tone="label2">{t('reports.toDate')}</T> : null}
          </VStack>
          {offset < 0
            ? <IconButton icon="chevronRight" label={t('reports.next')} variant="gray" onPress={() => setOffset(offset + 1)} />
            : <View style={{ width: 40 }} />}
        </HStack>
      </View>

      {report ? <Figures report={report} />
        : loading || !failure ? <ActivityIndicator color={c.label2} style={{ marginTop: space.xxl }} />
        : failure instanceof NetworkError
          ? <EmptyState icon="offline" hue="gray" title={t('reports.offlineTitle')} message={t('reports.offline')} action={t('common.retry')} onAction={reload} />
          : <EmptyState icon="warning" hue="orange" title={t('reports.failed')} message={describeError(failure, i18n)} action={t('common.retry')} onAction={reload} />}

      {report ? <Files period={period} /> : null}
      <Spacer />
    </Body>
  );
}

function Figures({ report }: { report: Report }) {
  const i18n = useT();
  const { t, date } = i18n;
  const { account } = useApp();
  const currency = report.currency || account?.currency || 'EUR';
  const [series, setSeries] = useState<(typeof SERIES)[number]>('earned');
  const { profit, cash, owed } = report;
  const loss = profit.profitMinor < 0;
  const quiet = profit.earnedMinor === 0 && profit.spentMinor === 0;
  const amount = (minor: number) => money(minor, currency);

  return (
    <>
      <Card style={{ marginHorizontal: space.lg, marginTop: space.lg }}>
        <T variant="footnote" weight="600" tone={loss ? 'red' : 'green'}>{t(loss ? 'reports.loss' : 'reports.profit')}</T>
        <T variant="metric" style={{ marginTop: 4 }}>{amount(Math.abs(profit.profitMinor))}</T>
        <HStack gap={space.xl} style={{ marginTop: space.sm }}>
          <VStack gap={0}>
            <T variant="footnote" tone="label2">{t('reports.earned')}</T>
            <T variant="headline">{amount(profit.earnedMinor)}</T>
          </VStack>
          <VStack gap={0}>
            <T variant="footnote" tone="label2">{t('reports.spent')}</T>
            <T variant="headline">{amount(profit.spentMinor)}</T>
          </VStack>
        </HStack>
      </Card>

      <Section title={t('reports.profitTitle')} footer={t('reports.profitNote')}>
        {quiet ? <ListRow first title={t('reports.empty')} titleTone="label2" lines={2} /> : (
          <>
            {profit.revenue.map((r, i) => (
              <ShareRow key={r.slug || r.name} first={i === 0} label={revenueLabel(i18n, r)} minor={r.minor} of={profit.earnedMinor} currency={currency} />
            ))}
            {profit.expenses.map((e, i) => (
              <ShareRow key={e.slug || e.name} first={i === 0 && profit.revenue.length === 0} hue="orange"
                label={categoryLabel(i18n, e)} minor={e.minor} of={profit.spentMinor} currency={currency} />
            ))}
            <Spacer size={space.sm} />
          </>
        )}
      </Section>

      <Section title={t('reports.trend')} plain>
        <Segmented style={{ marginBottom: space.md }} options={SERIES.map((value) => ({ value, label: t(`reports.${value}`) }))} value={series} onChange={setSeries} />
        <Card>
          <BarChart hue={SERIES_HUE[series]} format={amount} data={report.months.map((m) => ({
            label: date(m.month, 'monthShort'),
            // A month whose corrections outweigh its takings is below zero,
            // which a bar from the baseline cannot show; the line above says it.
            value: series === 'earned' ? m.earnedMinor : series === 'spent' ? m.spentMinor : m.collectedMinor,
          }))} />
        </Card>
      </Section>

      <Section title={t('reports.cash')} footer={t('reports.cashNote')}>
        {cash.byInstrument.length === 0 ? <ListRow first title={t('reports.noCash')} titleTone="label2" /> : (
          <>
            <ListRow first title={t('reports.collected')} value={amount(cash.totalMinor)} valueTone="label" />
            {cash.byInstrument.map((r) => (
              <ShareRow key={r.instrument} hue="green" label={instrumentLabel(i18n, r.instrument)} minor={r.minor} of={cash.totalMinor} currency={currency} />
            ))}
            <Spacer size={space.sm} />
          </>
        )}
      </Section>

      <Section title={t('reports.owed')}>
        {owed.totalMinor === 0 ? <ListRow first icon="checkCircle" hue="green" title={t('reports.nothingOwed')} /> : (
          <>
            <ListRow first title={t('invoices.total')} value={amount(owed.totalMinor)} valueTone="label" />
            {owed.notDueMinor > 0 ? <ShareRow label={t('reports.notDue')} minor={owed.notDueMinor} of={owed.totalMinor} currency={currency} hue="green" /> : null}
            {owed.buckets.filter((b) => b.minor > 0).map((b) => (
              <ShareRow key={b.fromDays} hue="red" minor={b.minor} of={owed.totalMinor} currency={currency}
                label={b.toDays === null ? t('reports.lateOver', { days: b.fromDays - 1 }) : t('reports.late', { from: b.fromDays, to: b.toDays })} />
            ))}
            <Spacer size={space.sm} />
          </>
        )}
      </Section>

      <Section footer={t('reports.unearnedNote')}>
        <ListRow first icon="hourglass" hue="indigo" title={t('reports.unearned')} value={amount(report.unearnedMinor)} valueTone="label" />
      </Section>

      {report.trial ? (
        <Section footer={t(report.trial.balanced ? 'reports.checkedNote' : 'reports.unbalancedNote')}>
          <ListRow first icon={report.trial.balanced ? 'checkCircle' : 'warning'} hue={report.trial.balanced ? 'green' : 'red'}
            title={t(report.trial.balanced ? 'reports.checked' : 'reports.unbalanced')} value={amount(report.trial.debitsMinor)} />
        </Section>
      ) : null}
    </>
  );
}

function revenueLabel({ t }: I18n, line: { slug: string; name: string }): string {
  const key = `reports.revenue.${line.slug}`;
  const ours = t(key as TKey);
  return ours === key ? line.name : ours;
}

function Files({ period }: { period: Period }) {
  const { api } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const [busy, setBusy] = useState<ExportKind | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const working = useRef(false);

  const send = async (kind: ExportKind) => {
    if (DEMO) { setNote(t('reports.demoExport')); return; }
    if (working.current) return;
    working.current = true;
    setBusy(kind);
    setNote(null);
    try {
      const file = await fetchExport(api, kind, period);
      await shareTextFile(file.name, file.text);
    } catch (cause) {
      setNote(describeError(cause, i18n));
    } finally {
      working.current = false;
      setBusy(null);
    }
  };

  return (
    <Section title={t('reports.export')} footer={t('reports.exportNote')}>
      {note ? <Banner tone="orange" message={note} style={{ margin: space.md }} /> : null}
      {EXPORTS.map((kind, i) => (
        <ListRow key={kind} first={i === 0} icon={FILE_ICON[kind]} hue="tint" title={t(`reports.files.${kind}`)}
          subtitle={busy === kind ? t('common.loading') : t(`reports.fileDetail.${kind}`)} value="CSV" onPress={() => { void send(kind); }} />
      ))}
    </Section>
  );
}
