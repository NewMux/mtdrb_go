/**
 * Today.
 *
 * The first screen, and the one the product is really about: who is in front
 * of me, what are we doing, and what happens when this session ends.
 *
 * Four layers, top to bottom. The day at a glance (a ring that fills as the
 * roster is marked). Session prep for whoever is next: what hurts, what was
 * said last time, what they are working towards. The nudges — the few things worth acting on today, each
 * one tap from its fix. And the schedule, where tapping a session opens its
 * outcome buttons in place: marking attendance happens between sets, and a
 * navigation animation for a two-second decision is time the trainer stands
 * still for.
 */

import React, { useCallback, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { markAttendance } from '@/features/actions';
import { nudges, weekGlance, type Nudge } from '@/features/insights';
import { dismissChecklist, setupChecklist, type ChecklistKey } from '@/features/onboarding';
import { hasPrep, sessionPrep, type SessionPrep } from '@/features/notes';
import { nextSession } from '@/features/programs';
import { todaysRoster, type RosterEntry } from '@/features/queries';
import { openOrStartWorkout } from '@/features/workflow';
import type { AttendanceStatus } from '@/api/types';
import { useT, type TKey } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Ring } from '@/ui/charts';
import {
  Avatar, Button, Card, EmptyState, HStack, IconButton, IconTile, ListRow, Page, ProgressBar, Section,
  Spacer, Stat, StatGrid, T, Tag, tap, VStack,
} from '@/ui/components';
import { Icon } from '@/ui/icon';
import { InjuryFlags, PrepDetails, TagChips } from '@/ui/notes';
import { ActionSheet } from '@/ui/sheet';
import { inTab } from '@/ui/screen';
import { SyncBadge } from '@/ui/sync-badge';
import { clockTime, dateText, unitLabel } from '@/ui/format';
import type { IconName } from '@/ui/icon';
import { useLowBalance } from '@/ui/settings';
import { type Hue, makeStyles, radius, space, TOUCH, useTheme } from '@/ui/theme';

const OUTCOMES: { status: Exclude<AttendanceStatus, 'scheduled'>; icon: IconName; hue: Hue }[] = [
  { status: 'completed', icon: 'checkCircle', hue: 'green' },
  { status: 'no_show', icon: 'closeCircle', hue: 'red' },
  { status: 'late_cancel', icon: 'clock', hue: 'orange' },
  { status: 'early_cancel', icon: 'calendar', hue: 'gray' },
];

interface Entry extends RosterEntry {
  plan: string | null;
  prep: SessionPrep;
}

export default inTab(TodayScreen);

function TodayScreen() {
  const { db, account, touch, syncNow, sync } = useApp();
  const router = useRouter();
  const s = useStyles();
  const { t, time, number } = useT();
  const attempt = useAttempt();
  const [open, setOpen] = useState<string | null>(null);
  const [allTips, setAllTips] = useState(false);
  /** The client being marked attended with nothing left on their pack. */
  const [noCredit, setNoCredit] = useState<Entry | null>(null);

  const roster = useQuery(async (database): Promise<Entry[]> => {
    const rows = await todaysRoster(database);
    return Promise.all(rows.map(async (r) => {
      const next = await nextSession(database, r.clientId);
      return { ...r, plan: next ? t('home.plan', { day: next.day.name, week: next.week }) : null, prep: await sessionPrep(database, r.clientId) };
    }));
  }, []);
  const lowBalance = useLowBalance();
  const tips = useQuery((database) => nudges(database), []);
  const week = useQuery((database) => weekGlance(database), []);

  useFocusEffect(useCallback(() => { roster.reload(); tips.reload(); week.reload(); }, [roster.reload, tips.reload, week.reload]));

  const mark = (entry: Entry, status: AttendanceStatus, allowOverdraft = false) => attempt(async () => {
    if (!db) return;
    await markAttendance(db, entry.attendeeId, status, { allowOverdraft });
    tap(status === 'completed' ? 'success' : 'medium');
    setOpen(null);
    touch();
    void syncNow();
  });

  /**
   * Journey A's hinge.
   *
   * The local balance is a mirror and may be stale, so this is a warning and
   * not a refusal — the server holds the real answer and will refuse if it has
   * to. What the trainer gets is the choice: sell a renewal, or let this one
   * run into overdraft, decided before the client leaves.
   */
  const attended = (entry: Entry) => {
    if (entry.creditsRemaining > 0) { void mark(entry, 'completed'); return; }
    setNoCredit(entry);
  };

  const train = (entry: Entry) => attempt(async () => {
    if (!db) return;
    const { id, created } = await openOrStartWorkout(db, entry.clientId, { sessionId: entry.sessionId });
    if (created) touch();
    router.push({ pathname: '/workout/[id]', params: { id, client: entry.clientId, name: entry.clientName } });
  });

  const act = (n: Nudge) => {
    switch (n.kind) {
      case 'overdue': router.push({ pathname: '/business', params: { segment: 'invoices' } }); break;
      case 'draft':
        if (n.invoiceId) router.push({ pathname: '/invoice/[id]', params: { id: n.invoiceId } });
        else router.push({ pathname: '/business', params: { segment: 'invoices' } });
        break;
      case 'unmarked': router.push('/calendar'); break;
      case 'renew':
        if (n.clientId) router.push({ pathname: '/client/[id]', params: { id: n.clientId } });
        else router.push({ pathname: '/clients', params: { filter: 'low' } });
        break;
      default:
        if (n.clientId) router.push({ pathname: '/client/[id]', params: { id: n.clientId } });
    }
  };

  const entries = roster.data ?? [];
  const marked = entries.filter((e) => e.status !== 'scheduled').length;
  const next = entries.find((e) => e.status === 'scheduled' && new Date(e.endsAt) > new Date());
  const firstName = (account?.display_name ?? '').split(' ')[0] || t('home.coach');
  const today = dateText(new Date(), { weekday: 'short', day: 'numeric', month: 'short' });

  return (
    <Page
      title={t('nav.today')}
      eyebrow={today}
      refreshing={sync.running}
      onRefresh={() => { void syncNow(); }}
      trailing={
        <>
          <SyncBadge />
          <IconButton icon="plus" label={t('titles.create')} onPress={() => router.push('/quick')} />
          <Pressable accessibilityRole="button" accessibilityLabel={t('nav.settings')} onPress={() => { tap(); router.push('/settings'); }} style={s.me}>
            <Avatar name={account?.display_name ?? t('home.coach')} size={40} />
          </Pressable>
        </>
      }
    >
      {/* The day at a glance. */}
      <Card style={s.hero}>
        <HStack gap={space.lg}>
          <Ring value={entries.length ? marked / entries.length : 0} hue="green" size={76} stroke={10}>
            <T variant="headline">{entries.length ? `${marked}/${entries.length}` : '0'}</T>
          </Ring>
          <VStack gap={2} style={{ flex: 1 }}>
            <T variant="title3" weight="700">
              {entries.length === 0 ? t('home.clearDay', { name: firstName }) :
                marked === entries.length ? t('home.allMarked') : t('home.toGo', { count: entries.length - marked })}
            </T>
            <T variant="subhead" tone="label2">
              {next
                ? t('home.next', { name: next.clientName, time: clockTime(next.startsAt) })
                : entries.length === 0 ? t('home.nothingToday') : t('home.nothingLeft')}
            </T>
          </VStack>
        </HStack>
      </Card>

      {next ? (
        <Section title={t('prep.title')} plain>
          <Card accessibilityLabel={t('prep.for', { name: next.clientName, time: time(next.startsAt) })}>
            <HStack gap={space.md}>
              <Avatar name={next.clientName} size={44} />
              <VStack gap={0} style={{ flex: 1 }}>
                <T variant="headline" lines={1}>{t('prep.for', { name: next.clientName, time: time(next.startsAt) })}</T>
                <T variant="footnote" tone="label2" lines={1}>
                  {next.plan ?? ([next.sessionTypeName, next.location].filter(Boolean).join(' · ') || t('common.session'))}
                </T>
              </VStack>
            </HStack>
            {next.prep.tags.length > 0 ? (
              <HStack gap={6} wrap style={{ marginTop: space.sm }}>
                <TagChips tags={next.prep.tags} />
              </HStack>
            ) : null}
            <Spacer size={space.md} />
            {hasPrep(next.prep)
              ? <PrepDetails prep={next.prep} />
              : <T variant="subhead" tone="label2">{t('prep.nothing')}</T>}
            <Spacer size={space.md} />
            <HStack gap={space.sm}>
              <Button label={t('home.startWorkout')} icon="play" variant="filled" size="medium" style={{ flex: 1 }} full onPress={() => { void train(next); }} />
              <IconButton icon="person" label={t('prep.open')} size={44} variant="gray"
                onPress={() => router.push({ pathname: '/client/[id]', params: { id: next.clientId } })} />
            </HStack>
          </Card>
        </Section>
      ) : null}

      <SetupCard />

      {(tips.data ?? []).length > 0 ? (
        <Section
          title={t('home.forYou')}
          action={(tips.data ?? []).length > TIP_LIMIT ? (allTips ? t('home.showLess') : t('home.showAll', { count: (tips.data ?? []).length })) : undefined}
          onAction={() => setAllTips(!allTips)}
        >
          {(tips.data ?? []).slice(0, allTips ? undefined : TIP_LIMIT).map((n, i) => (
            <ListRow
              key={n.key}
              first={i === 0}
              leading={<IconTile icon={NUDGE_ICON[n.kind]} hue={NUDGE_HUE[n.kind]} />}
              title={n.title}
              subtitle={n.detail}
              accessibilityHint={t(n.kind === 'draft' && !n.invoiceId ? 'home.opensInvoices' : HINT[n.kind])}
              onPress={() => act(n)}
            />
          ))}
        </Section>
      ) : null}

      <Section title={t('home.schedule')} action={t('nav.calendar')} onAction={() => router.push('/calendar')} plain>
        {entries.length === 0 ? (
          <Card>
            <EmptyState
              icon="calendar"
              title={t('home.nothingBooked')}
              message={roster.loading ? t('common.loading') : t('home.nothingBookedBody')}
              action={t('home.book')}
              onAction={() => router.push('/session/new')}
            />
          </Card>
        ) : (
          <VStack gap={space.md}>
            {entries.map((entry) => {
              const expanded = open === entry.attendeeId;
              const done = entry.status !== 'scheduled';
              return (
                <Card key={entry.attendeeId} padded={false}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={[
                      t('home.clientAt', { name: entry.clientName, time: clockTime(entry.startsAt) }),
                      entry.plan ?? entry.sessionTypeName, t(`outcomes.${entry.status}`),
                      entry.creditsRemaining < 0 ? t('home.owed', { count: -entry.creditsRemaining })
                        : entry.creditsRemaining === 0 ? t('home.noneLeft') : t('counts.sessionsLeft', { count: entry.creditsRemaining }),
                      entry.prep.injuries.length > 0 ? t('injuries.flagged') : null,
                    ].filter(Boolean).join(t('common.listSeparator'))}
                    accessibilityHint={t('home.markHint')}
                    accessibilityState={{ expanded }}
                    onPress={() => { tap('select'); setOpen(expanded ? null : entry.attendeeId); }}
                    style={({ pressed }) => [s.session, pressed && { opacity: 0.7 }]}
                  >
                    <View style={s.time}>
                      <T variant="headline" tone={done ? 'label2' : 'label'}>{clockTime(entry.startsAt)}</T>
                      <T variant="caption" tone="label2">{length(entry.startsAt, entry.endsAt)}</T>
                    </View>
                    <View style={s.rail} />
                    <Avatar name={entry.clientName} size={42} />
                    <VStack gap={3} style={{ flex: 1 }}>
                      <T variant="headline" lines={1} tone={done ? 'label2' : 'label'}>{entry.clientName}</T>
                      <T variant="footnote" tone="label2" lines={2}>
                        {entry.plan ?? ([entry.sessionTypeName, entry.location].filter(Boolean).join(' · ') || t('common.session'))}
                      </T>
                      <HStack gap={6} wrap>
                        <StatusTag status={entry.status} />
                        <InjuryFlags injuries={entry.prep.injuries} />
                        <Tag
                          label={entry.creditsRemaining <= 0 ? (entry.creditsRemaining < 0 ? t('home.owed', { count: -entry.creditsRemaining }) : t('home.noneLeft')) : t('counts.left', { count: entry.creditsRemaining })}
                          hue={entry.creditsRemaining <= 0 ? 'red' : entry.creditsRemaining <= lowBalance ? 'orange' : 'gray'}
                        />
                      </HStack>
                    </VStack>
                  </Pressable>

                  {expanded ? (
                    <View style={s.drawer}>
                      {entry !== next && hasPrep(entry.prep) ? <PrepDetails prep={entry.prep} /> : null}
                      <View style={s.outcomes}>
                        {OUTCOMES.map((o) => (
                          <Outcome
                            key={o.status}
                            {...o}
                            label={t(`outcomes.${o.status}`)}
                            active={entry.status === o.status}
                            onPress={() => {
                              if (o.status === 'completed') attended(entry);
                              else void mark(entry, o.status);
                            }}
                          />
                        ))}
                      </View>
                      <HStack gap={space.sm}>
                        <Button label={t('home.startWorkout')} icon="play" variant="filled" style={{ flex: 1 }} full onPress={() => { void train(entry); }} />
                        <Button
                          label={t('home.profile')}
                          icon="person"
                          variant="gray"
                          onPress={() => router.push({ pathname: '/client/[id]', params: { id: entry.clientId } })}
                        />
                      </HStack>
                    </View>
                  ) : null}
                </Card>
              );
            })}
          </VStack>
        )}
      </Section>

      <Section title={t('home.week')} plain>
        <StatGrid>
          <Stat icon="calendar" hue="tint" label={t('home.booked')} value={number(week.data?.booked ?? 0)} footnote={t('home.stillToCome', { count: week.data?.remaining ?? 0 })} />
          <Stat icon="checkCircle" hue="green" label={t('home.attended')} value={number(week.data?.completed ?? 0)} />
          <Stat
            icon="heartPulse" hue="pink" label={t('home.attendance')}
            value={week.data?.attendanceRate == null ? '—' : `${Math.round(week.data.attendanceRate * 100)}`}
            unit={week.data?.attendanceRate == null ? undefined : '%'}
            footnote={t('home.last30')}
          />
          <Stat icon="strength" hue="orange" label={t('home.workouts')} value={number(week.data?.workoutsLogged ?? 0)} footnote={t('home.loggedThisWeek')} />
        </StatGrid>
      </Section>

      {sync.pending > 0 ? (
        <T variant="footnote" tone="label2" align="center" style={{ marginTop: space.xl, paddingHorizontal: space.xxl }}>
          {t('home.pending', { count: sync.pending })}
        </T>
      ) : null}
      <Spacer size={space.lg} />

      <ActionSheet
        visible={!!noCredit}
        title={noCredit ? t('home.noCredit', { name: noCredit.clientName }) : undefined}
        message={t('home.noCreditBody')}
        onClose={() => setNoCredit(null)}
        actions={noCredit ? [
          {
            label: t('home.renew'), icon: 'cart', hue: 'tint',
            onPress: () => router.push({ pathname: '/sell-package', params: { client: noCredit.clientId, name: noCredit.clientName } }),
          },
          { label: t('home.recordOverdraft'), icon: 'invoice', hue: 'orange', onPress: () => { void mark(noCredit, 'completed', true); } },
        ] : []}
      />
    </Page>
  );
}

const CHECKLIST_ICON: Record<ChecklistKey, IconName> = {
  client: 'personAdd', goal: 'target', programme: 'programs', booking: 'calendar', package: 'cart', invoice: 'share',
};

/**
 * "Get set up": the first week of a practice as six things to do, from the
 * local mirror, so it ticks itself off the moment the trainer acts. Hidden
 * once dismissed; when everything is done it says so and offers to go.
 */
function SetupCard() {
  const { db, touch } = useApp();
  const { t } = useT();
  const router = useRouter();
  const { c } = useTheme();
  const attempt = useAttempt();
  const list = useQuery((database) => setupChecklist(database), []);
  useFocusEffect(useCallback(() => { list.reload(); }, [list.reload]));

  const data = list.data;
  if (!data || data.dismissed) return null;
  const complete = data.done === data.total;

  const dismiss = () => attempt(async () => {
    if (!db) return;
    await dismissChecklist(db);
    touch();
  });
  const open = (key: ChecklistKey) => {
    switch (key) {
      case 'client': router.push('/client/new'); break;
      case 'goal': router.push('/clients'); break;
      case 'programme': router.push('/programs'); break;
      case 'booking': router.push('/session/new'); break;
      case 'package':
      case 'invoice': router.push({ pathname: '/client/pick', params: { next: 'sell' } }); break;
    }
  };

  return (
    <Section title={t('checklist.title')} action={t('checklist.dismiss')} onAction={() => { void dismiss(); }}>
      <View style={{ padding: space.lg, gap: space.sm }}>
        <HStack justify="space-between">
          <T variant="subhead" weight="600">{complete ? t('checklist.allDone') : t('checklist.progress', { done: data.done, total: data.total })}</T>
          <T variant="subhead" tone="label2">{`${Math.round((data.done / data.total) * 100)}%`}</T>
        </HStack>
        <ProgressBar value={data.done / data.total} hue={complete ? 'green' : 'tint'} />
        {complete ? <T variant="footnote" tone="label2">{t('checklist.allDoneBody')}</T> : null}
      </View>
      {complete ? null : data.items.map((item) => (
        <ListRow
          key={item.key}
          leading={item.done
            ? <Icon name="checkCircle" size={26} color={c.green} />
            : <IconTile icon={CHECKLIST_ICON[item.key]} hue="tint" />}
          title={t(`checklist.items.${item.key}.title`)}
          titleTone={item.done ? 'label2' : 'label'}
          subtitle={item.done ? undefined : t(`checklist.items.${item.key}.hint`)}
          accessibilityLabel={item.done ? `${t(`checklist.items.${item.key}.title`)}, ${t('common.done')}` : undefined}
          onPress={item.done ? undefined : () => open(item.key)}
        />
      ))}
    </Section>
  );
}

/** Enough to act on between clients; the rest wait behind "Show All". */
const TIP_LIMIT = 4;

const NUDGE_ICON: Record<Nudge['kind'], IconName> = {
  renew: 'cart', overdue: 'invoice', inactive: 'message', unmarked: 'checkCircle', clearance: 'shield',
  goal_reached: 'trophy', goal_behind: 'target', draft: 'invoice', falling: 'down', expiring: 'hourglass',
};
/** Where pressing one goes, which its words do not say. */
const HINT: Record<Nudge['kind'], TKey> = {
  renew: 'home.opensClient', overdue: 'home.opensInvoices', inactive: 'home.opensClient', unmarked: 'home.opensCalendar',
  clearance: 'home.opensClient', goal_reached: 'home.opensClient', goal_behind: 'home.opensClient', draft: 'home.opensInvoice',
  falling: 'home.opensClient', expiring: 'home.opensClient',
};
const NUDGE_HUE: Record<Nudge['kind'], Hue> = {
  renew: 'orange', overdue: 'red', inactive: 'indigo', unmarked: 'green', clearance: 'pink',
  goal_reached: 'green', goal_behind: 'orange', draft: 'orange', falling: 'indigo', expiring: 'orange',
};

/** "60m", narrow enough to sit under the start time. */
function length(start: string, end: string): string {
  const m = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000);
  return Number.isFinite(m) && m > 0 ? `${m} ${unitLabel('min')}` : '';
}

function StatusTag({ status }: { status: AttendanceStatus }) {
  const { t } = useT();
  const label = t(`outcomes.${status}`);
  switch (status) {
    case 'completed': return <Tag label={label} hue="green" icon="check" />;
    case 'no_show': return <Tag label={label} hue="red" />;
    case 'late_cancel': return <Tag label={label} hue="orange" />;
    case 'early_cancel': return <Tag label={label} hue="gray" />;
    default: return <Tag label={label} hue="tint" />;
  }
}

function Outcome({
  label, icon, hue, active, onPress,
}: { label: string; icon: IconName; hue: Hue; active: boolean; onPress: () => void }) {
  const { c } = useTheme();
  const s = useStyles();
  const color = c.solid[hue];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [s.outcome, active && { backgroundColor: color }, pressed && { opacity: 0.7, transform: [{ scale: 0.96 }] }]}
    >
      <IconTile icon={icon} hue={active ? 'gray' : hue} size={30} />
      <T variant="caption" weight="600" style={active ? { color: '#FFF' } : undefined} align="center">{label}</T>
    </Pressable>
  );
}

const useStyles = makeStyles((c) => ({
  me: { padding: (TOUCH - 40) / 2, margin: -(TOUCH - 40) / 2 },
  hero: { marginHorizontal: space.lg },
  session: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  // Wide enough for 08:30 at the largest text size.
  time: { width: 60, alignItems: 'flex-start' },
  rail: { width: 3, alignSelf: 'stretch', borderRadius: 2, backgroundColor: c.tint, opacity: 0.8 },
  drawer: { paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.md },
  outcomes: { flexDirection: 'row', gap: space.sm },
  outcome: {
    flex: 1, alignItems: 'center', gap: 6, paddingVertical: space.md, borderRadius: radius.md,
    backgroundColor: c.surface2,
  },
}));
