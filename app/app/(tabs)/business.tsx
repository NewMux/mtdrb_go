/**
 * The business.
 *
 * Earned, owed, collected, spent — kept apart because they are different
 * things. "Earned this month" is revenue the ledger recognised as sessions
 * were delivered, and only the server can say it honestly, so it shows when
 * there is signal. Invoices, money collected, expenses and the prepaid
 * balance are on the device, so they are always here.
 *
 * Recording a payment does **not** flip an invoice to settled on this device.
 * Whether it settles depends on what else has been paid, possibly from another
 * device, and on the server's refusal to accept an overpayment — so the
 * invoice says the payment is waiting until the server agrees.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import type { DashboardSummary } from '@/api/types';
import { inFilter, isOpen, isOverdue, isUnfinished, listInvoices, type InvoiceFilter, type InvoiceRow } from '@/features/billing';
import { listExpenses, spentByCategory } from '@/features/expenses';
import { collectedByMonth, practiceStats, recentPayments } from '@/features/insights';
import { lowBalanceClients } from '@/features/queries';
import { listRecurring } from '@/features/recurring';
import { periodAt } from '@/features/reports';
import { atRisk, mayLeave } from '@/features/retention';
import { useT } from '@/i18n';
import { localDay } from '@/lib/day';
import { DEMO, useApp, useQuery } from '@/state/app';
import { AmountTag, categoryLabel, instrumentIcon, instrumentLabel, InvoiceTag, MoreRow, ShareRow } from '@/ui/business';
import { BarChart } from '@/ui/charts';
import {
  Avatar, Banner, Button, Card, ChipBar, EmptyState, IconButton, ListRow, Page, Section, Segmented, Spacer, Stat, StatGrid, T, Tag,
} from '@/ui/components';
import { money } from '@/ui/format';
import { useLowBalance } from '@/ui/settings';
import { inTab } from '@/ui/screen';
import { SyncBadge } from '@/ui/sync-badge';
import { space } from '@/ui/theme';

const SEGMENTS = ['overview', 'invoices', 'payments', 'expenses'] as const;
type SegmentKey = (typeof SEGMENTS)[number];
const PAGE = 50;

export default inTab(BusinessScreen);

function BusinessScreen() {
  const { sync, syncNow } = useApp();
  const { t, date } = useT();
  const router = useRouter();
  // In the address, not in state: another screen can open the tab at its
  // invoices, and a second visit to the same link still lands there.
  const params = useLocalSearchParams<{ segment?: string }>();
  const segment: SegmentKey = SEGMENTS.find((s) => s === params.segment) ?? 'overview';
  const [reload, setReload] = useState(0);

  return (
    <Page
      title={t('books.title')}
      eyebrow={date(new Date(), 'month')}
      refreshing={sync.running}
      onRefresh={() => { setReload((n) => n + 1); void syncNow(); }}
      trailing={<><SyncBadge /><IconButton icon="trend" label={t('books.reports')} onPress={() => router.push('/reports')} /></>}
    >
      <Segmented
        style={{ marginHorizontal: space.lg, marginBottom: space.lg }}
        options={SEGMENTS.map((value) => ({ value, label: t(`books.segments.${value}`) }))}
        value={segment}
        onChange={(value) => router.setParams({ segment: value })}
      />
      {segment === 'overview' ? <Overview reload={reload} />
        : segment === 'invoices' ? <Invoices />
        : segment === 'payments' ? <Payments /> : <Expenses />}
      <Spacer />
    </Page>
  );
}

function Overview({ reload }: { reload: number }) {
  const { api, account, revision } = useApp();
  const i18n = useT();
  const { t, number, date } = i18n;
  const router = useRouter();
  const currency = account?.currency ?? 'EUR';

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(!DEMO);
  /** What the server said when it answered but could not give the figures. */
  const [failure, setFailure] = useState<unknown>(null);

  const invoices = useQuery((db) => listInvoices(db), []);
  const months = useQuery((db) => collectedByMonth(db, 6), []);
  const stats = useQuery((db) => practiceStats(db), []);
  const month = periodAt('month', 0);
  const spent = useQuery((db) => spentByCategory(db, month.from, month.to), [month.from, month.to]);
  const lowBalance = useLowBalance();
  const renewals = useQuery((db) => lowBalanceClients(db, lowBalance), [lowBalance]);

  // Those running low have the list below; this counts who may be leaving.
  const risks = useQuery((db) => atRisk(db), []);
  const drifting = (risks.data ?? []).filter(mayLeave).length;

  const load = useCallback(async () => {
    if (DEMO) return;
    setLoading(true);
    setFailure(null);
    try {
      setSummary(await api.dashboard());
    } catch (cause) {
      // Offline is the normal case this app is built for; the device's own
      // figures still show, and the ledger's wait for signal. Anything else
      // is said out loud, with a way to ask again.
      setSummary(null);
      if (!(cause instanceof NetworkError)) setFailure(cause);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => { void load(); }, [load, revision, reload]);
  useFocusEffect(useCallback(() => {
    invoices.reload(); months.reload(); stats.reload(); spent.reload(); renewals.reload(); risks.reload();
  }, [invoices.reload, months.reload, stats.reload, spent.reload, renewals.reload, risks.reload]));

  const today = localDay();
  const open = (invoices.data ?? []).filter(isOpen);
  const owed = open.reduce((n, i) => n + i.totalMinor - i.paidMinor, 0);
  const overdue = open.filter((i) => isOverdue(i, today)).length;
  const series = (months.data ?? []).map((m) => ({ label: m.label, value: m.minor }));
  const thisMonth = series.at(-1)?.value ?? 0;
  const lastMonth = series.at(-2)?.value ?? 0;
  const delta = lastMonth > 0 ? Math.round(((thisMonth - lastMonth) / lastMonth) * 100) : null;
  const st = stats.data;
  const to = (segment: SegmentKey) => () => router.setParams({ segment });

  return (
    <>
      {failure ? (
        <Banner style={{ marginHorizontal: space.lg, marginBottom: space.lg }} tone="orange" message={describeError(failure, i18n)}
          action={t('common.retry')} onAction={() => { void load(); }} />
      ) : null}
      {summary ? (
        <Card style={{ marginHorizontal: space.lg }}>
          <T variant="footnote" weight="600" tone="green">{t('books.earned')}</T>
          <T variant="metric" style={{ marginTop: 4 }}>{money(summary.income_this_month.minor, summary.currency)}</T>
          <T variant="footnote" tone="label2">{t('books.earnedBody')}</T>
        </Card>
      ) : null}

      <Unfinished invoices={invoices.data ?? []} />

      <Section title={t('books.collected')} plain>
        <Card>
          <BarChart data={series} hue="green" format={(v) => money(v, currency)} />
          {delta !== null ? (
            <T variant="footnote" tone={delta >= 0 ? 'green' : 'red'} weight="600" style={{ marginTop: space.sm }}>
              {delta >= 0 ? '▲' : '▼'} {t('books.onLastMonth', { percent: Math.abs(delta) })}
            </T>
          ) : null}
        </Card>
      </Section>

      <Section title={t('books.numbers')} plain>
        {/* The grid brings its own margins, as a section does; only one is wanted. */}
        <View style={{ marginHorizontal: -space.lg }}><StatGrid>
          <Stat icon="invoice" hue="orange" label={t('books.owed')} value={money(owed, currency)} onPress={to('invoices')}
            footnote={overdue ? t('books.overdueCount', { count: overdue }) : t('books.openCount', { count: open.length })} />
          <Stat icon="receipt" hue="red" label={t('books.spent')} footnote={t('books.thisMonth')} onPress={to('expenses')}
            value={money((spent.data ?? []).reduce((n, c) => n + c.minor, 0), currency)} />
          <Stat icon="wallet" hue="indigo" label={t('books.prepaid')} value={number(st?.prepaidCredits ?? 0)} footnote={t('books.prepaidNote')} />
          <Stat icon="cart" hue="purple" label={t('books.averagePack')}
            value={st?.averagePackMinor == null ? '—' : money(st.averagePackMinor, currency)} />
          <Stat icon="clients" hue="tint" label={t('books.active')} value={number(st?.activeClients ?? 0)}
            footnote={st?.newThisMonth ? t('books.newThisMonth', { count: st.newThisMonth }) : undefined} />
          <Stat icon="checkCircle" hue="green" label={t('books.sessions')} value={number(st?.sessionsThisMonth ?? 0)} footnote={t('books.sessionsNote')} />
          <Stat icon="closeCircle" hue="red" label={t('books.noShow')}
            value={st?.noShowRate == null ? '—' : number(Math.round(st.noShowRate * 100))}
            unit={st?.noShowRate == null ? undefined : '%'} footnote={t('books.thisMonth')} />
        </StatGrid></View>
      </Section>

      <Section>
        <ListRow first icon="clients" hue={drifting > 0 ? 'orange' : 'tint'} title={t('books.insights')}
          subtitle={drifting > 0 ? t('books.atRisk', { count: drifting }) : t('books.insightsBody')} onPress={() => router.push('/insights')} />
        <ListRow icon="trend" hue="green" title={t('books.reports')} subtitle={t('books.reportsBody')} onPress={() => router.push('/reports')} />
      </Section>

      {!summary && !failure && !DEMO && !loading ? (
        <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="gray" icon="offline" message={t('books.earnedOffline')} />
      ) : null}

      {(renewals.data ?? []).length > 0 ? (
        <Section title={t('books.renewals')} footer={t('books.renewalsNote', { count: lowBalance })}>
          {(renewals.data ?? []).map((c, i) => (
            <ListRow
              key={c.id}
              first={i === 0}
              leading={<Avatar name={c.fullName} size={36} />}
              title={c.fullName}
              subtitle={[
                c.creditsRemaining < 0 ? t('books.overdrawn') : c.creditsRemaining === 0 ? t('books.outOfSessions') : t('books.left', { count: c.creditsRemaining }),
                c.lastSessionOn ? t('books.lastIn', { date: date(c.lastSessionOn, 'short') }) : null,
              ].filter(Boolean).join(' · ')}
              value={t('books.renew')}
              valueTone="tint"
              onPress={() => router.push({ pathname: '/sell-package', params: { client: c.id, name: c.fullName } })}
            />
          ))}
        </Section>
      ) : null}
    </>
  );
}

/**
 * Drafts: what a repeating invoice made for the trainer to check, and sales
 * that dropped before they were issued. Each opens its invoice, which is where
 * it is issued or deleted: those ask the server, and say so if they fail.
 */
function Unfinished({ invoices }: { invoices: InvoiceRow[] }) {
  const { account } = useApp();
  const { t } = useT();
  const router = useRouter();
  const drafts = invoices.filter(isUnfinished);
  const rows = (some: InvoiceRow[]) => some.map((inv, i) => (
    <ListRow
      key={inv.id}
      first={i === 0}
      leading={<Avatar name={inv.clientName} size={36} />}
      title={inv.clientName}
      subtitle={t('invoices.notIssued')}
      trailing={<AmountTag amount={money(inv.totalMinor, inv.currency || account?.currency || 'EUR')} tag={<InvoiceTag invoice={inv} />} />}
      onPress={() => router.push({ pathname: '/invoice/[id]', params: { id: inv.id } })}
    />
  ));
  const [ready, dropped] = [drafts.filter((d) => d.recurringId), drafts.filter((d) => !d.recurringId)];
  return (
    <>
      {ready.length > 0 ? (
        <Section title={t('invoices.ready', { count: ready.length })} footer={t('invoices.readyNote')}>{rows(ready)}</Section>
      ) : null}
      {dropped.length > 0 ? (
        <Section title={t('invoices.unfinished', { count: dropped.length })} footer={t('invoices.unfinishedNote')}>{rows(dropped)}</Section>
      ) : null}
    </>
  );
}

const FILTERS: InvoiceFilter[] = ['open', 'overdue', 'paid', 'void', 'all'];

function Invoices() {
  const { account } = useApp();
  const { t, due, number } = useT();
  const router = useRouter();
  const [filter, setFilter] = useState<InvoiceFilter>('open');
  const [shown, setShown] = useState(PAGE);
  const invoices = useQuery((db) => listInvoices(db), []);
  useFocusEffect(useCallback(() => { invoices.reload(); }, [invoices.reload]));

  const all = invoices.data ?? [];
  const today = localDay();
  const rows = all.filter((i) => inFilter(i, filter, today));
  // What needs chasing first, soonest due at the top; the rest newest first.
  if (filter === 'open' || filter === 'overdue') {
    rows.sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'));
  }
  const sell = () => router.push({ pathname: '/client/pick', params: { next: 'sell' } });
  const repeating = useQuery((db) => listRecurring(db), []);
  useFocusEffect(useCallback(() => { repeating.reload(); }, [repeating.reload]));
  const active = (repeating.data ?? []).filter((r) => !r.paused && r.nextRunOn !== null).length;
  const repeats = (
    <Section>
      <ListRow first icon="repeat" hue="indigo" title={t('recurring.row')} subtitle={repeating.data?.length === 0 ? t('recurring.rowNone') : undefined}
        value={active > 0 ? number(active) : undefined} onPress={() => router.push('/recurring')} />
    </Section>
  );

  if (invoices.data && all.length === 0) {
    return (
      <>
        <EmptyState icon="invoice" title={t('invoices.none')} message={t('invoices.noneBody')} action={t('invoices.sell')} onAction={sell} />
        {repeats}
      </>
    );
  }
  return (
    <>
      <ChipBar
        options={FILTERS.map((value) => ({
          value, label: t(`invoices.filters.${value}`), count: all.filter((i) => inFilter(i, value, today)).length,
        }))}
        value={filter}
        onChange={(v) => { setFilter(v); setShown(PAGE); }}
      />
      {/* "All" lists them among the rest. */}
      {filter === 'all' ? null : <Unfinished invoices={all} />}
      {invoices.data && rows.length === 0 ? (
        filter === 'open'
          ? <EmptyState icon="checkCircle" hue="green" title={t('invoices.noneOpen')} message={t('invoices.noneOpenBody')} />
          : <EmptyState icon="invoice" hue="gray" title={t('invoices.noneHere')} />
      ) : (
        <Section>
          {rows.slice(0, shown).map((inv, i) => {
            const amount = isOpen(inv) ? inv.totalMinor - inv.paidMinor : inv.totalMinor;
            return (
              <ListRow
                key={inv.id}
                first={i === 0}
                leading={<Avatar name={inv.clientName} size={36} />}
                title={inv.clientName}
                subtitle={[inv.number ?? t('invoices.notIssued'), isOpen(inv) ? due(inv.dueDate) : null].filter(Boolean).join(' · ')}
                trailing={<AmountTag amount={money(amount, inv.currency || account?.currency || 'EUR')} tag={<InvoiceTag invoice={inv} />} />}
                onPress={() => router.push({ pathname: '/invoice/[id]', params: { id: inv.id } })}
              />
            );
          })}
          <MoreRow hidden={rows.length - shown} onPress={() => setShown(shown + PAGE)} />
        </Section>
      )}
      {repeats}
      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
        <Button label={t('invoices.sell')} icon="cart" variant="tinted" full onPress={sell} />
      </View>
    </>
  );
}

function Payments() {
  const { account } = useApp();
  const i18n = useT();
  const { t, date } = i18n;
  const router = useRouter();
  const [shown, setShown] = useState(PAGE);
  const payments = useQuery((db) => recentPayments(db, 1000), []);
  useFocusEffect(useCallback(() => { payments.reload(); }, [payments.reload]));
  const rows = payments.data ?? [];

  if (payments.data && rows.length === 0) {
    return <EmptyState icon="money" hue="green" title={t('paymentsList.none')} message={t('paymentsList.noneBody')} />;
  }
  return (
    <Section>
      {rows.slice(0, shown).map((p, i) => (
        <ListRow
          key={p.id}
          first={i === 0}
          icon={instrumentIcon(p.instrument)}
          hue="green"
          title={p.clientName || t('paymentsList.payment')}
          subtitle={[instrumentLabel(i18n, p.instrument), date(p.receivedOn, 'short'), p.invoiceNumber].filter(Boolean).join(' · ')}
          value={money(p.amountMinor, p.currency || account?.currency || 'EUR')}
          valueTone="label"
          onPress={() => router.push({ pathname: '/invoice/[id]', params: { id: p.invoiceId } })}
        />
      ))}
      <MoreRow hidden={rows.length - shown} onPress={() => setShown(shown + PAGE)} />
    </Section>
  );
}

function Expenses() {
  const { account } = useApp();
  const i18n = useT();
  const { t, date } = i18n;
  const router = useRouter();
  const currency = account?.currency ?? 'EUR';
  const [shown, setShown] = useState(PAGE);
  const expenses = useQuery((db) => listExpenses(db, 1000), []);
  const month = periodAt('month', 0);
  const byCategory = useQuery((db) => spentByCategory(db, month.from, month.to), [month.from, month.to]);
  useFocusEffect(useCallback(() => { expenses.reload(); byCategory.reload(); }, [expenses.reload, byCategory.reload]));

  const rows = expenses.data ?? [];
  const add = () => router.push('/expense/new');
  if (expenses.data && rows.length === 0) {
    return <EmptyState icon="receipt" hue="orange" title={t('expenses.none')} message={t('expenses.noneBody')} action={t('expenses.add')} onAction={add} />;
  }
  const totals = byCategory.data ?? [];
  const spent = totals.reduce((n, c) => n + c.minor, 0);
  return (
    <>
      <Card style={{ marginHorizontal: space.lg }}>
        <T variant="footnote" weight="600" tone="label2">{t('expenses.thisMonth')}</T>
        <T variant="metric" style={{ marginTop: 4 }}>{money(spent, currency)}</T>
        <Spacer size={space.md} />
        <Button label={t('expenses.add')} icon="plus" variant="tinted" size="medium" full onPress={add} />
      </Card>
      {totals.length > 1 ? (
        <Section title={t('expenses.byCategory')}>
          {totals.map((c, i) => (
            <ShareRow key={c.category} first={i === 0} hue="orange" minor={c.minor} of={spent} currency={currency}
              label={categoryLabel(i18n, { slug: c.category, name: c.name, isSystem: c.isSystem })} />
          ))}
          <Spacer size={space.sm} />
        </Section>
      ) : null}
      <Section>
        {rows.slice(0, shown).map((e, i) => {
          const category = categoryLabel(i18n, { slug: e.category, name: e.categoryName, isSystem: e.isSystem });
          return (
            <ListRow
              key={e.id}
              first={i === 0}
              icon="receipt"
              hue={e.voidedAt || e.standing === 'refused' ? 'gray' : 'orange'}
              title={e.vendor || category}
              titleTone={e.voidedAt ? 'label2' : undefined}
              subtitle={[e.vendor ? category : null, date(e.spentOn, 'short')].filter(Boolean).join(' · ')}
              trailing={(
                <AmountTag amount={money(e.amountMinor, e.currency || currency)}
                  tag={e.voidedAt ? <Tag label={t('expenses.voided')} />
                    : e.standing === 'refused' ? <Tag label={t('expenses.refused')} hue="red" />
                    : e.standing === 'waiting' && !DEMO ? <Tag label={t('expenses.waiting')} hue="orange" /> : null} />
              )}
              onPress={() => router.push({ pathname: '/expense/[id]', params: { id: e.id } })}
            />
          );
        })}
        <MoreRow hidden={rows.length - shown} onPress={() => setShown(shown + PAGE)} />
      </Section>
    </>
  );
}
