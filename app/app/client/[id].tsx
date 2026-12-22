/**
 * A client.
 *
 * Laid out like an iOS contact card: who they are and the four things a
 * trainer does with someone — message, book, train, sell — then four views.
 *
 * Overview is what a trainer checks before the client walks in: sessions
 * left, where they are in their programme, anything flagged, what is booked.
 * Training is the lifting record; Progress is the body; Notes is the coach's
 * timeline and the injury log; Billing is the money.
 */

import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { reversePayment, setClientArchived, updateClient } from '@/features/actions';
import { clearParq, intakeProgress, latestParq } from '@/features/intake';
import {
  deleteGoal, goalsWithProgress, goalTitle, isManual, listGoals, setGoalStatus, siteLabel, type GoalWithProgress,
} from '@/features/goals';
import { adherence, clientFlags, liftRecords, type LiftRecord } from '@/features/insights';
import { bodyReadings, deleteReading, siteSeries, type BodyReading } from '@/features/measurements';
import { buildMessage, MESSAGE_KINDS, type MessageKind } from '@/features/messages';
import { openOutside, sendMessage } from '@/lib/send-message';
import { clientPhotos } from '@/features/photos';
import { listRecurring } from '@/features/recurring';
import { nextSession } from '@/features/programs';
import {
  clientDetail, clientPackages, clientPayments, outstandingInvoices, recentWorkouts,
  type ClientPayment,
} from '@/features/queries';
import { upcomingFor } from '@/features/scheduling';
import { openOrStartWorkout } from '@/features/workflow';
import {
  clientTags, currentInjuries, deleteInjury, latestNote, listInjuries, listNotes, setInjuryStatus,
  type Injury, type InjuryStatus,
} from '@/features/notes';
import { daysUntil, i18nFor, ltr, useT, type I18n, type Locale, type TKey } from '@/i18n';
import { shipped } from '@/i18n/library';
import { localDay } from '@/lib/day';
import { useApp, useQuery } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { LineChart, Ring, Sparkline } from '@/ui/charts';
import {
  Avatar, Banner, Body, Button, Card, EmptyState, Field, HStack, IconButton, IconTile, ListRow,
  ProgressBar, Section, Segmented, Spacer, T, Tag, tap, VStack,
} from '@/ui/components';
import { GoalCard } from '@/ui/goals';
import { SiteCharts } from '@/ui/measurements';
import { InjuryFlags, NoteBody, TagChips, severityHue, useInjuryLine } from '@/ui/notes';
import { RecurringRow } from '@/ui/recurring';
import { Icon, type IconName } from '@/ui/icon';
import { ActionSheet } from '@/ui/sheet';
import {
  bodyFat as formatBodyFat, centimetres, clockTime, dateText, load as formatLoad, money, shortDate,
} from '@/ui/format';
import { useLowBalance } from '@/ui/settings';
import { HeaderSide } from '@/ui/header';
import { makeStyles, radius, space, useTheme, wash, type Hue } from '@/ui/theme';

type Tab = 'overview' | 'training' | 'progress' | 'notes' | 'billing';

export default function ClientScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { db, account, touch, syncNow, prefs } = useApp();
  const router = useRouter();
  const s = useStyles();
  const { c } = useTheme();
  const attempt = useAttempt();
  const [tab, setTab] = useState<Tab>('overview');
  const [messaging, setMessaging] = useState<'pick' | 'whatsapp' | 'sms' | null>(null);
  const { t, locale, number } = useT();
  const { fontScale } = useWindowDimensions();
  /** A language picked for the messages here, over the one the client reads. */
  const [chosen, setWriting] = useState<Locale | null>(null);
  const [goalMenu, setGoalMenu] = useState<GoalWithProgress | null>(null);
  const [celebrating, setCelebrating] = useState<GoalWithProgress | null>(null);
  const [deleting, setDeleting] = useState<GoalWithProgress | null>(null);
  const [clearing, setClearing] = useState(false);

  const lowBalance = useLowBalance();
  const client = useQuery((d) => clientDetail(d, id), [id]);
  const plan = useQuery((d) => nextSession(d, id), [id]);
  const upcoming = useQuery((d) => upcomingFor(d, id, 4), [id]);
  const flags = useQuery((d) => clientFlags(d, id), [id]);
  const stick = useQuery((d) => adherence(d, id), [id]);
  const packs = useQuery((d) => clientPackages(d, id), [id]);
  const invoices = useQuery((d) => outstandingInvoices(d, id), [id]);
  const goals = useQuery((d) => goalsWithProgress(d, id), [id]);
  const intake = useQuery((d) => intakeProgress(d, id), [id]);
  const parq = useQuery((d) => latestParq(d, id), [id]);
  const injuries = useQuery((d) => currentInjuries(d, id), [id]);
  const tags = useQuery((d) => clientTags(d, id), [id]);
  const lastNote = useQuery((d) => latestNote(d, id), [id]);

  const reload = useCallback(() => {
    client.reload(); plan.reload(); upcoming.reload(); flags.reload(); stick.reload(); packs.reload(); invoices.reload(); goals.reload();
    intake.reload(); parq.reload(); injuries.reload(); tags.reload(); lastNote.reload();
  }, [client.reload, plan.reload, upcoming.reload, flags.reload, stick.reload, packs.reload, invoices.reload, goals.reload, intake.reload, parq.reload,
    injuries.reload, tags.reload, lastNote.reload]);
  useFocusEffect(useCallback(() => { reload(); }, [reload]));

  const profile = client.data;
  const writing = chosen ?? profile?.reads ?? locale;
  const currency = account?.currency ?? 'EUR';

  const train = () => attempt(async () => {
    if (!db || !profile) return;
    const { id: workoutId, created } = await openOrStartWorkout(db, profile.id);
    if (created) touch();
    router.push({ pathname: '/workout/[id]', params: { id: workoutId, client: profile.id, name: profile.fullName } });
  });

  if (!profile) {
    return (
      <Body>
        <EmptyState icon="person" title={client.loading ? t('common.loading') : t('clientProfile.notHere')} message={client.loading ? undefined : t('clientProfile.notHereBody')} />
      </Body>
    );
  }

  const owed = (invoices.data ?? []).reduce((n, i) => n + i.totalMinor - i.paidMinor, 0);
  const activePack = (packs.data ?? []).find((p) => p.status === 'active' || p.status === 'exhausted');
  const firstName = profile.fullName.split(' ')[0] ?? profile.fullName;

  const activeGoals = (goals.data ?? []).filter((g) => g.status === 'active');
  const pastGoals = (goals.data ?? []).filter((g) => g.status !== 'active');
  // The goal worth congratulating them on: one just reached, or the latest achieved.
  const celebrated = celebrating
    ?? activeGoals.find((g) => g.progress.pace === 'reached')
    ?? pastGoals.find((g) => g.status === 'achieved')
    ?? null;

  const openGoal = (goal?: GoalWithProgress) => router.push({
    pathname: '/client/goal', params: goal ? { client: profile.id, goal: goal.id } : { client: profile.id },
  });
  const changeGoal = (goal: GoalWithProgress, status: 'achieved' | 'abandoned' | 'active') => attempt(async () => {
    if (!db) return;
    await setGoalStatus(db, goal.id, status);
    tap(status === 'achieved' ? 'success' : 'light');
    touch(); goals.reload(); void syncNow();
    if (status === 'achieved') setTimeout(() => setCelebrating(goal), 300);
  });

  const messageCtx = {
    goalTitle: celebrated ? goalTitle(celebrated, writing) : null,
    firstName,
    trainerName: (account?.display_name ?? '').split(' ')[0],
    creditsRemaining: profile.creditsRemaining,
    nextSession: upcoming.data?.[0] ? upcoming.data[0].startsAt : null,
    owed: owed > 0 ? { minor: owed, currency } : null,
    nextExpiry: profile.nextExpiry && profile.nextExpiry >= localDay() ? profile.nextExpiry : null,
  };

  // The stand-in for a trainer with no name on file is a word of the message,
  // so it is said in the message's language.
  const write = (kind: MessageKind, goal = messageCtx.goalTitle) => buildMessage(kind, {
    ...messageCtx, goalTitle: goal, trainerName: messageCtx.trainerName || i18nFor(writing, 'latn').t('clientProfile.yourCoach'),
  }, writing);

  /** Offered under the messages: the same ones in the other language. */
  const otherLanguage = (again: () => void) => ({
    label: t(writing === 'ar' ? 'messages.inEnglish' : 'messages.inArabic'), icon: 'globe' as IconName,
    onPress: () => { setWriting(writing === 'ar' ? 'en' : 'ar'); again(); },
  });

  const send = (channel: 'whatsapp' | 'sms', text: string) => attempt(async () => {
    if (!(await sendMessage(channel, profile?.phone ?? null, text))) throw new Error(t('shares.cannotOpen'));
  });
  const recordClearance = () => attempt(async () => {
    if (!db || !parq.data) return;
    await clearParq(db, parq.data);
    tap('success');
    touch(); reload(); void syncNow();
  });
  const unarchive = () => attempt(async () => {
    if (!db) return;
    await setClientArchived(db, profile.id, false);
    touch(); reload(); void syncNow();
  });

  return (
    <>
      <Stack.Screen options={{
        title: '',
        headerRight: () => (
          <HeaderSide>
            <IconButton icon="edit" label={t('editClient.title')} size={34} variant="gray"
              onPress={() => router.push({ pathname: '/client/edit', params: { id: profile.id } })} />
          </HeaderSide>
        ),
      }} />
      <Body>
        {/* Contact card */}
        <VStack align="center" gap={space.xs} style={{ paddingHorizontal: space.lg }}>
          <Avatar name={profile.fullName} size={88} />
          <Spacer size={space.sm} />
          <T variant="title1" align="center">{profile.fullName}</T>
          <T variant="subhead" tone="label2" align="center">
            {[profile.phone && ltr(profile.phone), profile.email].filter(Boolean).join(' · ') || t('clientProfile.noContact')}
          </T>
          {(flags.data ?? []).length > 0 || (injuries.data ?? []).length > 0 ? (
            <HStack gap={6} style={{ marginTop: space.sm }} wrap justify="center">
              <InjuryFlags injuries={injuries.data ?? []} />
              {(flags.data ?? []).map((f) => <Tag key={f.key} label={f.label} hue={f.hue} icon="warning" />)}
            </HStack>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={(tags.data ?? []).length ? `${t('tags.edit')}: ${(tags.data ?? []).map((x) => x.name).join(t('common.listSeparator'))}` : t('tags.edit')}
            onPress={() => { tap(); router.push({ pathname: '/client/tags', params: { client: profile.id } }); }}
            style={({ pressed }) => [{ minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center', justifyContent: 'center' }, pressed && { opacity: 0.6 }]}
          >
            <TagChips tags={tags.data ?? []} />
            {(tags.data ?? []).length === 0 ? <Tag label={t('tags.title')} hue="gray" icon="plus" /> : null}
          </Pressable>
        </VStack>

        {profile.status === 'archived' || profile.status === 'paused' ? (
          <Banner
            style={{ marginHorizontal: space.lg, marginTop: space.lg }}
            tone="gray"
            icon={profile.status === 'archived' ? 'archive' : 'pause'}
            message={t(profile.status === 'archived' ? 'editClient.archivedBanner' : 'editClient.pausedBanner')}
            action={profile.status === 'archived' ? t('editClient.unarchive') : undefined}
            onAction={() => { void unarchive(); }}
          />
        ) : null}

        <View style={s.actions}>
          <QuickAction icon="message" label={t('clientProfile.message')} onPress={() => setMessaging('pick')} />
          {/* Nobody books a session for someone who has left: unarchive first. */}
          {profile.status !== 'archived' ? (
            <QuickAction icon="calendar" label={t('clientProfile.book')} onPress={() => router.push({ pathname: '/session/new', params: { client: profile.id } })} />
          ) : null}
          <QuickAction icon="play" label={t('clientProfile.train')} onPress={() => { void train(); }} />
          <QuickAction icon="cart" label={t('clientProfile.sell')} onPress={() => router.push({ pathname: '/sell-package', params: { client: profile.id, name: profile.fullName } })} />
        </View>

        <View style={{ paddingHorizontal: space.lg }}>
          <Segmented
            options={[
              { value: 'overview', label: t('clientProfile.overview') },
              { value: 'training', label: t('clientProfile.training') },
              { value: 'progress', label: t('clientProfile.progress') },
              { value: 'notes', label: t('notes.tab') },
              { value: 'billing', label: t('clientProfile.billing') },
            ] as const}
            value={tab}
            onChange={setTab}
          />
        </View>

        {tab === 'overview' ? (
          <>
            <View style={[s.duo, fontScale > 1.15 && { flexDirection: 'column' }]}>
              <Card style={{ flex: 1 }} onPress={() => setTab('billing')} accessibilityLabel={`${t('clientProfile.sessionsLeft')}: ${number(profile.creditsRemaining)}`}>
                <HStack gap={space.md}>
                  <Ring
                    value={activePack && activePack.creditsTotal > 0 ? Math.max(0, profile.creditsRemaining) / activePack.creditsTotal : 0}
                    hue={profile.creditsRemaining <= 0 ? 'red' : profile.creditsRemaining <= lowBalance ? 'orange' : 'green'}
                    size={58} stroke={6}
                  >
                    <T variant="headline">{ltr(String(profile.creditsRemaining))}</T>
                  </Ring>
                  <VStack gap={0} style={{ flex: 1 }}>
                    <T variant="footnote" tone="label2">{t('clientProfile.sessionsLeft')}</T>
                    <T variant="subhead" weight="600" lines={2}>
                      {profile.creditsRemaining < 0 ? t('clientProfile.overdrawn') : activePack ? t('clientProfile.ofTotal', { count: activePack.creditsTotal }) : t('clientProfile.noPack')}
                    </T>
                  </VStack>
                </HStack>
              </Card>
              <Card style={{ flex: 1 }}>
                <HStack gap={space.md}>
                  <Ring value={stick.data?.rate ?? 0} hue="pink" size={58} stroke={6}>
                    <T variant="caption" weight="700">{stick.data?.rate == null ? '—' : `${Math.round(stick.data.rate * 100)}%`}</T>
                  </Ring>
                  <VStack gap={0} style={{ flex: 1 }}>
                    <T variant="footnote" tone="label2">{t('clientProfile.attendance')}</T>
                    <T variant="subhead" weight="600">{stick.data ? t('clientProfile.doneOf', { done: stick.data.done, total: stick.data.total }) : '—'}</T>
                  </VStack>
                </HStack>
              </Card>
            </View>

            {profile.creditsRemaining <= lowBalance && profile.status !== 'archived' ? (
              <Banner
                style={{ marginHorizontal: space.lg, marginTop: space.md }}
                tone={profile.creditsRemaining <= 0 ? 'red' : 'orange'}
                icon="cart"
                title={profile.creditsRemaining <= 0 ? t('clientProfile.outTitle') : t('clientProfile.lowTitle')}
                message={profile.creditsRemaining <= 0 ? t('clientProfile.outBody') : t('clientProfile.lowBody', { sessions: t('counts.sessionsLeft', { count: profile.creditsRemaining }) })}
                action={t('clientProfile.sellPackage')}
                onAction={() => router.push({ pathname: '/sell-package', params: { client: profile.id, name: profile.fullName } })}
              />
            ) : null}

            {profile.status !== 'archived' && intake.data && (intake.data.next !== null || intake.data.needsClearance) ? (
              <Section title={t('intake.profile.title')} footer={t('intake.profile.progress', { done: intake.data.completed, total: intake.data.total })}>
                {intake.data.needsClearance ? (
                  <ListRow first icon="shield" hue="red" title={t('intake.profile.recordClearance')}
                    subtitle={parq.data ? t('intake.parq.recordedOn', { date: shortDate(parq.data.completedAt) }) : undefined}
                    onPress={() => setClearing(true)} />
                ) : null}
                {!intake.data.done.health ? (
                  <ListRow first={!intake.data.needsClearance} icon="heartPulse" hue="orange" title={t('intake.profile.recordParq')}
                    onPress={() => router.push({ pathname: '/client/parq', params: { client: profile.id } })} />
                ) : null}
                {!intake.data.done.waiver ? (
                  <ListRow first={!intake.data.needsClearance && intake.data.done.health} icon="signature" hue="orange" title={t('intake.profile.signWaiver')}
                    onPress={() => router.push({ pathname: '/client/waiver', params: { client: profile.id } })} />
                ) : null}
                {intake.data.next !== null ? (
                  <ListRow
                    first={!intake.data.needsClearance && intake.data.done.health && intake.data.done.waiver}
                    icon="list" hue="tint" title={t('intake.profile.resume')}
                    subtitle={t(`intake.steps.${intake.data.next}.title` as TKey)}
                    onPress={() => router.push({ pathname: '/client/new', params: { client: profile.id, step: intake.data!.next! } })}
                  />
                ) : null}
              </Section>
            ) : null}

            <Section title={t('goals.title')} action={t('goals.add')} onAction={() => openGoal()} plain>
              {activeGoals.length === 0 ? (
                <Card>
                  <EmptyState
                    icon="target"
                    hue="indigo"
                    title={t('goals.emptyTitle')}
                    message={t('goals.emptyMessage', { name: firstName })}
                    action={t('goals.add')}
                    onAction={() => openGoal()}
                  />
                </Card>
              ) : (
                <Card padded={false}>
                  {activeGoals.map((g, i) => (
                    <View key={g.id} style={i > 0 ? { borderTopWidth: 0.5, borderTopColor: c.separator } : undefined}>
                      <GoalCard goal={g} units={prefs.units} onPress={() => setGoalMenu(g)} />
                    </View>
                  ))}
                </Card>
              )}
            </Section>

            <Section title={t('clientProfile.program')} action={plan.data ? t('clientProfile.change') : undefined} onAction={() => router.push({ pathname: '/program/assign', params: { client: profile.id } })} plain>
              {plan.data ? (
                <Card>
                  <HStack gap={space.md}>
                    <IconTile icon="programs" hue="tint" size={40} />
                    <VStack gap={0} style={{ flex: 1 }}>
                      <T variant="headline" lines={1}>{plan.data.program.name}</T>
                      <T variant="subhead" tone="label2">{t('clientProfile.weekOf', { week: Math.min(plan.data.week, plan.data.totalWeeks), total: plan.data.totalWeeks })}</T>
                    </VStack>
                  </HStack>
                  <Spacer size={space.md} />
                  <ProgressBar value={plan.data.completed / Math.max(1, plan.data.planned)} />
                  <T variant="footnote" tone="label2" style={{ marginTop: 6 }}>
                    {t('clientProfile.workoutsDone', { done: plan.data.completed, total: plan.data.planned })}
                  </T>
                  <Spacer size={space.md} />
                  <View style={s.nextUp}>
                    <VStack gap={2} style={{ flex: 1 }}>
                      <T variant="caption2" tone="label2" weight="700">{t('clientProfile.upNext').toUpperCase()}</T>
                      <T variant="headline">{plan.data.day.name}</T>
                      <T variant="footnote" tone="label2" lines={1}>
                        {firstOf(plan.data.day.prescriptions.map((p) => shipped(p.exercise_name ?? '')), t)}
                      </T>
                    </VStack>
                    <Button label={t('clientProfile.start')} icon="play" variant="filled" size="medium" onPress={() => { void train(); }} />
                  </View>
                </Card>
              ) : (
                <Card>
                  <EmptyState
                    icon="programs"
                    title={t('clientProfile.noProgram')}
                    message={t('clientProfile.noProgramBody')}
                    action={t('clientProfile.assign')}
                    onAction={() => router.push({ pathname: '/program/assign', params: { client: profile.id } })}
                  />
                </Card>
              )}
            </Section>

            <Section title={t('clientProfile.upcoming')} action={t('clientProfile.book')} onAction={() => router.push({ pathname: '/session/new', params: { client: profile.id } })}>
              {(upcoming.data ?? []).length === 0 ? (
                <ListRow first title={t('home.nothingBooked')} titleTone="label2" accessory="none" />
              ) : (upcoming.data ?? []).map((u, i) => (
                <ListRow
                  key={u.sessionId}
                  first={i === 0}
                  icon="calendar"
                  hue="tint"
                  title={dateText(new Date(u.startsAt), { weekday: 'long', day: 'numeric', month: 'short' })}
                  subtitle={`${clockTime(u.startsAt)} · ${u.typeName}`}
                  onPress={() => router.push({ pathname: '/session/[id]', params: { id: u.sessionId } })}
                />
              ))}
            </Section>

            {pastGoals.length > 0 ? (
              <Section title={t('goals.past')} plain>
                <Card padded={false}>
                  {pastGoals.map((g, i) => (
                    <View key={g.id} style={i > 0 ? { borderTopWidth: 0.5, borderTopColor: c.separator } : undefined}>
                      <GoalCard goal={g} units={prefs.units} onPress={() => setGoalMenu(g)} />
                    </View>
                  ))}
                </Card>
              </Section>
            ) : null}

            <Section title={t('notes.title')} action={lastNote.data ? t('notes.tab') : t('notes.add')}
              onAction={() => (lastNote.data ? setTab('notes') : router.push({ pathname: '/client/note', params: { client: profile.id } }))} plain>
              {lastNote.data ? (
                <Card onPress={() => setTab('notes')} accessibilityLabel={t('notes.tab')}>
                  <NoteBody note={lastNote.data} lines={4} />
                </Card>
              ) : (
                <Card onPress={() => router.push({ pathname: '/client/note', params: { client: profile.id } })}>
                  <T variant="body" tone="label2">{t('notes.emptyTitle')}</T>
                </Card>
              )}
            </Section>
          </>
        ) : null}

        {tab === 'notes' ? (
          <NotesTab clientId={profile.id} firstName={firstName} background={profile.notes}
            onChanged={() => { touch(); reload(); void syncNow(); }} />
        ) : null}

        {tab === 'training' ? <TrainingTab clientId={profile.id} units={prefs.units} /> : null}
        {tab === 'progress' ? <ProgressTab clientId={profile.id} units={prefs.units} /> : null}
        {tab === 'billing' ? (
          <BillingTab
            clientId={profile.id}
            currency={currency}
            onSell={() => router.push({ pathname: '/sell-package', params: { client: profile.id, name: profile.fullName } })}
            onPay={(invoice) => router.push({ pathname: '/payment', params: { invoice } })}
          />
        ) : null}
      </Body>

      <ActionSheet
        visible={messaging === 'pick'}
        title={t('clientProfile.messageTo', { name: firstName })}
        onClose={() => setMessaging(null)}
        actions={[
          { label: 'WhatsApp', icon: 'message', hue: 'green', onPress: () => setTimeout(() => setMessaging('whatsapp'), 250) },
          { label: t('clientProfile.textMessage'), icon: 'message', hue: 'tint', onPress: () => setTimeout(() => setMessaging('sms'), 250) },
          ...(profile.phone ? [{ label: t('clientProfile.call'), icon: 'phone' as IconName, hue: 'green' as Hue, onPress: () => { void attempt(() => openOutside(`tel:${profile.phone}`)); } }] : []),
        ]}
      />
      <ActionSheet
        visible={messaging === 'whatsapp' || messaging === 'sms'}
        title={t('clientProfile.chooseMessage')}
        message={t('clientProfile.chooseMessageBody')}
        onClose={() => setMessaging(null)}
        actions={[
          ...MESSAGE_KINDS.filter((kind) => (kind !== 'goal' || messageCtx.goalTitle) && (kind !== 'expiring' || messageCtx.nextExpiry)).map((kind) => {
            const text = write(kind);
            const channel = messaging === 'sms' ? 'sms' : 'whatsapp';
            return { label: t(`messages.labels.${kind}`), detail: text, onPress: () => { void send(channel, text); } };
          }),
          otherLanguage(() => setMessaging(messaging)),
        ]}
      />

      <ActionSheet
        visible={clearing}
        title={t('intake.profile.clearanceTitle')}
        message={t('intake.profile.clearanceBody', { name: firstName })}
        onClose={() => setClearing(false)}
        actions={[{ label: t('intake.profile.recordClearance'), icon: 'shield', hue: 'green', onPress: () => { void recordClearance(); } }]}
      />
      <ActionSheet
        visible={goalMenu !== null}
        title={goalMenu ? goalTitle(goalMenu) : undefined}
        onClose={() => setGoalMenu(null)}
        actions={goalMenu ? [
          ...(goalMenu.status === 'active' ? [
            { label: t('goals.actions.achieved'), icon: 'trophy' as IconName, hue: 'green' as Hue, onPress: () => { void changeGoal(goalMenu, 'achieved'); } },
            ...(isManual(goalMenu.metric) ? [{ label: t('goals.actions.update'), icon: 'edit' as IconName, onPress: () => openGoal(goalMenu) }] : []),
            { label: t('goals.actions.edit'), icon: 'edit' as IconName, onPress: () => openGoal(goalMenu) },
            { label: t('goals.actions.abandon'), icon: 'close' as IconName, onPress: () => { void changeGoal(goalMenu, 'abandoned'); } },
          ] : [
            ...(goalMenu.status === 'achieved' ? [{ label: t('goals.actions.celebrate'), icon: 'party' as IconName, hue: 'green' as Hue, onPress: () => setTimeout(() => setCelebrating(goalMenu), 250) }] : []),
            { label: t('goals.actions.reopen'), icon: 'repeat' as IconName, onPress: () => { void changeGoal(goalMenu, 'active'); } },
          ]),
          { label: t('goals.actions.delete'), icon: 'trash' as IconName, destructive: true, onPress: () => setTimeout(() => setDeleting(goalMenu), 250) },
        ] : []}
      />
      <ActionSheet
        visible={deleting !== null}
        title={t('goals.actions.delete')}
        message={t('goals.deleteHint')}
        onClose={() => setDeleting(null)}
        actions={deleting ? [
          { label: t('goals.actions.abandon'), icon: 'close', onPress: () => { void changeGoal(deleting, 'abandoned'); } },
          { label: t('goals.actions.delete'), icon: 'trash', destructive: true, onPress: () => {
            if (!db) return;
            void attempt(async () => { await deleteGoal(db, deleting); touch(); goals.reload(); void syncNow(); });
          } },
        ] : []}
      />
      <ActionSheet
        visible={celebrating !== null}
        title={t('goals.celebrateTitle')}
        message={celebrating ? t('goals.celebrateBody', { name: firstName, title: goalTitle(celebrating) }) : undefined}
        onClose={() => setCelebrating(null)}
        actions={celebrating ? [...(['whatsapp', 'sms'] as const).map((channel) => {
          const text = write('goal', goalTitle(celebrating, writing));
          return {
            label: channel === 'whatsapp' ? 'WhatsApp' : t('clientProfile.textMessage'), icon: 'message' as IconName,
            hue: (channel === 'whatsapp' ? 'green' : 'tint') as Hue, detail: text,
            onPress: () => { void send(channel, text); },
          };
        }), otherLanguage(() => setCelebrating(celebrating))] : []}
      />
    </>
  );
}

/** The first three exercises, and how many more there are. */
function firstOf(names: string[], t: I18n['t']): string {
  const shown = names.slice(0, 3).join(t('common.listSeparator'));
  return names.length > 3 ? t('clientProfile.more', { names: shown, count: names.length - 3 }) : shown;
}

function QuickAction({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  const { c } = useTheme();
  const s = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => { tap(); onPress(); }}
      style={({ pressed }) => [s.quick, pressed && { opacity: 0.7, transform: [{ scale: 0.96 }] }]}
    >
      <Icon name={icon} size={20} color={c.tint} />
      <T variant="caption" weight="600" tone="tint" align="center">{label}</T>
    </Pressable>
  );
}

/**
 * The injury log, the client's standing background, and the timeline of
 * dated notes. Background is the old single notes field, kept for what does
 * not date ("works nights"); everything that happened goes in a note.
 */
function NotesTab({ clientId, firstName, background, onChanged }: {
  clientId: string; firstName: string; background: string; onChanged: () => void;
}) {
  const { db } = useApp();
  const router = useRouter();
  const { t, date } = useT();
  const { c } = useTheme();
  const line = useInjuryLine();
  const injuries = useQuery((d) => listInjuries(d, clientId), [clientId]);
  const notes = useQuery((d) => listNotes(d, clientId), [clientId]);
  useFocusEffect(useCallback(() => { injuries.reload(); notes.reload(); }, [injuries.reload, notes.reload]));
  const attempt = useAttempt();
  const [menu, setMenu] = useState<Injury | null>(null);
  const [deleting, setDeleting] = useState<Injury | null>(null);
  const [text, setText] = useState(background);
  const [editing, setEditing] = useState(false);

  const current = (injuries.data ?? []).filter((i) => i.status !== 'resolved');
  const resolved = (injuries.data ?? []).filter((i) => i.status === 'resolved');
  const openInjury = (injury?: Injury) => router.push({
    pathname: '/client/injury', params: injury ? { client: clientId, injury: injury.id } : { client: clientId },
  });
  const move = (injury: Injury, status: InjuryStatus) => attempt(async () => {
    if (!db) return;
    await setInjuryStatus(db, injury.id, status);
    tap(status === 'resolved' ? 'success' : 'light');
    injuries.reload(); onChanged();
  });
  // Starts from what is on file now, so text synced from another device while
  // the tab was open is edited, not overwritten.
  const startBackground = () => { setText(background); setEditing(true); };
  const saveBackground = () => attempt(async () => {
    if (!db) return;
    await updateClient(db, clientId, { notes: text });
    setEditing(false);
    onChanged();
  });

  const injuryRow = (i: Injury, first: boolean) => (
    <ListRow
      key={i.id}
      first={first}
      icon="bandage"
      hue={i.status === 'resolved' ? 'gray' : severityHue(i.severity)}
      title={i.title}
      subtitle={line(i)}
      value={t(`injuries.statuses.${i.status}` as TKey)}
      valueTone={i.status === 'active' ? 'red' : i.status === 'recovering' ? 'orange' : 'label2'}
      onPress={() => setMenu(i)}
    />
  );

  return (
    <>
      <Section title={t('injuries.title')} action={t('injuries.add')} onAction={() => openInjury()}>
        {current.length === 0 ? (
          <EmptyState icon="bandage" hue="green" title={t('injuries.emptyTitle')} message={t('injuries.emptyMessage')} />
        ) : current.map((i, n) => injuryRow(i, n === 0))}
      </Section>
      {resolved.length > 0 ? (
        <Section title={t('injuries.history')}>
          {resolved.map((i, n) => injuryRow(i, n === 0))}
        </Section>
      ) : null}

      <Section title={t('notes.background')} action={editing ? t('common.save') : t('common.edit')}
        onAction={() => { if (editing) void saveBackground(); else startBackground(); }} plain
        footer={t('notes.backgroundFooter', { name: firstName })}>
        {editing ? (
          <Field value={text} onChangeText={setText} multiline autoFocus placeholder={t('notes.backgroundPlaceholder')} />
        ) : (
          <Card onPress={startBackground}>
            <T variant="body" tone={background ? 'label' : 'label2'}>{background || t('notes.backgroundEmpty')}</T>
          </Card>
        )}
      </Section>

      <Section title={t('notes.title')} action={t('notes.add')} onAction={() => router.push({ pathname: '/client/note', params: { client: clientId } })} plain>
        {(notes.data ?? []).length === 0 ? (
          <Card>
            <EmptyState icon="note" hue="indigo" title={t('notes.emptyTitle')} message={t('notes.emptyMessage', { name: firstName })}
              action={t('notes.add')} onAction={() => router.push({ pathname: '/client/note', params: { client: clientId } })} />
          </Card>
        ) : (
          <Card padded={false}>
            {(notes.data ?? []).map((n, i) => (
              <Pressable
                key={n.id}
                accessibilityRole="button"
                accessibilityLabel={[t(`notes.kinds.${n.kind}` as TKey), date(n.notedAt, 'medium'), n.body].join(t('common.listSeparator'))}
                accessibilityHint={t('notes.editNote')}
                onPress={() => { tap(); router.push({ pathname: '/client/note', params: { client: clientId, note: n.id } }); }}
                style={({ pressed }) => [{ padding: space.lg }, i > 0 && { borderTopWidth: 0.5, borderTopColor: c.separator }, pressed && { backgroundColor: c.fill2 }]}
              >
                <NoteBody note={n} />
              </Pressable>
            ))}
          </Card>
        )}
      </Section>

      <ActionSheet
        visible={menu !== null}
        title={menu?.title}
        message={menu ? line(menu) : undefined}
        onClose={() => setMenu(null)}
        actions={menu ? [
          ...(menu.status === 'active' ? [{ label: t('injuries.actions.recovering'), icon: 'heartPulse' as IconName, hue: 'orange' as Hue, onPress: () => { void move(menu, 'recovering'); } }] : []),
          ...(menu.status !== 'resolved' ? [{ label: t('injuries.actions.resolved'), icon: 'checkCircle' as IconName, hue: 'green' as Hue, onPress: () => { void move(menu, 'resolved'); } }] : []),
          ...(menu.status !== 'active' ? [{ label: t('injuries.actions.flareUp'), icon: 'warning' as IconName, hue: 'red' as Hue, onPress: () => { void move(menu, 'active'); } }] : []),
          { label: t('injuries.actions.edit'), icon: 'edit' as IconName, onPress: () => openInjury(menu) },
          { label: t('injuries.actions.delete'), icon: 'trash' as IconName, destructive: true, onPress: () => setTimeout(() => setDeleting(menu), 250) },
        ] : []}
      />
      <ActionSheet
        visible={deleting !== null}
        title={t('injuries.actions.delete')}
        message={t('injuries.deleteHint')}
        onClose={() => setDeleting(null)}
        actions={deleting ? [
          ...(deleting.status !== 'resolved' ? [{ label: t('injuries.actions.resolved'), icon: 'checkCircle' as IconName, hue: 'green' as Hue, onPress: () => { void move(deleting, 'resolved'); } }] : []),
          { label: t('injuries.actions.delete'), icon: 'trash' as IconName, destructive: true, onPress: () => {
            if (!db) return;
            void attempt(async () => { await deleteInjury(db, deleting); injuries.reload(); onChanged(); });
          } },
        ] : []}
      />
    </>
  );
}

function TrainingTab({ clientId, units }: { clientId: string; units: 'kg' | 'lb' }) {
  const router = useRouter();
  const { t } = useT();
  const lifts = useQuery((d) => liftRecords(d, clientId, 6), [clientId]);
  const workouts = useQuery((d) => recentWorkouts(d, clientId, 8), [clientId]);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <>
      <Section title={t('clientProfile.records')} plain footer={t('clientProfile.recordsFooter')}>
        {(lifts.data ?? []).length === 0 ? (
          <Card><EmptyState icon="trophy" hue="yellow" title={t('clientProfile.noLifts')} message={t('clientProfile.noLiftsBody')} /></Card>
        ) : (
          <Card padded={false}>
            {(lifts.data ?? []).map((l, i) => (
              <LiftRow key={l.exerciseId} lift={l} units={units} first={i === 0} open={open === l.exerciseId} onPress={() => setOpen(open === l.exerciseId ? null : l.exerciseId)} />
            ))}
          </Card>
        )}
      </Section>

      <Section title={t('clientProfile.recentWorkouts')}>
        {(workouts.data ?? []).length === 0 ? (
          <ListRow first title={t('clientProfile.noWorkouts')} titleTone="label2" accessory="none" />
        ) : (workouts.data ?? []).map((w, i) => (
          <ListRow
            key={w.id}
            first={i === 0}
            icon={w.status === 'completed' ? 'checkCircle' : 'play'}
            hue={w.status === 'completed' ? 'green' : 'orange'}
            title={shortDate(w.performedOn)}
            subtitle={[
              t('counts.sets', { count: w.setCount }),
              w.volumeGrams > 0 ? t('clientProfile.moved', { load: formatLoad(w.volumeGrams, units).replace(/\.\d+/, '') }) : null,
            ].filter(Boolean).join(' · ')}
            value={w.status === 'completed' ? undefined : t('clientProfile.inProgress')}
            valueTone="orange"
            onPress={() => router.push({ pathname: '/workout/[id]', params: { id: w.id, client: clientId } })}
            accessory="chevron"
            action={w.status === 'completed' && w.setCount > 0 ? (
              <IconButton icon="share" size={44} variant="gray" label={t('shares.shareWorkout', { date: shortDate(w.performedOn) })}
                onPress={() => router.push({ pathname: '/workout/share', params: { id: w.id } })} />
            ) : undefined}
          />
        ))}
      </Section>
    </>
  );
}

function LiftRow({ lift, units, first, open, onPress }: { lift: LiftRecord; units: 'kg' | 'lb'; first: boolean; open: boolean; onPress: () => void }) {
  const { c } = useTheme();
  const history = lift.history.map((h) => h.e1rm);
  const gain = history.length > 1 ? history[history.length - 1]! - history[0]! : 0;
  return (
    <View style={!first ? { borderTopWidth: 0.5, borderTopColor: c.separator } : undefined}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => { tap('select'); onPress(); }} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg }, pressed && { backgroundColor: c.fill2 }]}>
        <IconTile icon="trophy" hue="yellow" size={32} />
        <VStack gap={0} style={{ flex: 1 }}>
          <T variant="body" weight="600" lines={1}>{shipped(lift.name)}</T>
          <T variant="footnote" tone="label2">
            {formatLoad(lift.bestLoadGrams, units)} × {lift.bestReps} · {shortDate(lift.on)}
          </T>
        </VStack>
        <VStack gap={2} align="flex-end">
          <T variant="headline">{formatLoad(halfKg(lift.bestE1rmGrams), units)}</T>
          {gain > 0 ? <T variant="caption" tone="green" weight="600">▲ {formatLoad(halfKg(gain), units)}</T> : <Sparkline values={history} hue="yellow" width={48} height={16} />}
        </VStack>
      </Pressable>
      {open && lift.history.length > 1 ? (
        <View style={{ paddingHorizontal: space.lg, paddingBottom: space.lg }}>
          <LineChart
            hue="orange"
            data={lift.history.map((h) => ({ label: shortDate(h.on), value: halfKg(h.e1rm) }))}
            format={(v) => formatLoad(v, units)}
          />
        </View>
      ) : null}
    </View>
  );
}

/** An estimate is not worth more precision than a half-kilo plate. */
function halfKg(grams: number): number {
  return Math.round(grams / 500) * 500;
}

function ProgressTab({ clientId, units }: { clientId: string; units: 'kg' | 'lb' }) {
  const { db, touch, syncNow } = useApp();
  const router = useRouter();
  const { t } = useT();
  const history = useQuery((d) => bodyReadings(d, clientId), [clientId]);
  const photos = useQuery((d) => clientPhotos(d, clientId), [clientId]);
  const goals = useQuery((d) => listGoals(d, clientId), [clientId]);
  const attempt = useAttempt();
  const [picked, setPicked] = useState<BodyReading | null>(null);
  const [everything, setEverything] = useState(false);

  const chrono = useMemo(() => history.data ?? [], [history.data]);
  const rows = useMemo(() => [...chrono].reverse(), [chrono]);
  const sites = useMemo(() => siteSeries(chrono), [chrono]);
  const lastPhoto = (photos.data ?? []).at(-1);
  const weights = chrono.filter((r) => r.weightGrams != null).map((r) => ({ label: shortDate(r.measuredOn), value: r.weightGrams! }));
  const fats = chrono.filter((r) => r.bodyFatBP != null).map((r) => ({ label: shortDate(r.measuredOn), value: r.bodyFatBP! }));
  const weightChange = weights.length > 1 ? weights[weights.length - 1]!.value - weights[0]!.value : null;
  // Green is whichever way their goal points: down for a fat-loss client, up
  // for one building muscle. Without a goal, down reads as progress, as most
  // weigh-ins are about losing.
  const active = (goals.data ?? []).filter((g) => g.status === 'active');
  const weightGoal = active.find((g) => g.metric === 'body_weight');
  const wantsGain = weightGoal ? weightGoal.direction === 'increase' : active.some((g) => g.kind === 'gain_muscle');
  const goodChange = weightChange !== null && (wantsGain ? weightChange >= 0 : weightChange <= 0);

  const measure = (entry?: string) => router.push({ pathname: '/client/measure', params: entry ? { client: clientId, entry } : { client: clientId } });
  const remove = (entry: BodyReading) => attempt(async () => {
    setPicked(null);
    if (!db) return;
    await deleteReading(db, clientId, entry.id);
    touch();
    void syncNow();
  });
  const summary = (r: BodyReading) => [
    r.weightGrams != null ? formatLoad(r.weightGrams, units) : null,
    r.bodyFatBP != null ? formatBodyFat(r.bodyFatBP) : null,
  ].filter(Boolean).join(' · ');

  return (
    <>
      <Section title={t('shares.section')} footer={t('shares.sectionHint')}>
        <ListRow first icon="trend" hue="indigo" title={t('shares.reportTitle')} subtitle={t('shares.reportRow')}
          onPress={() => router.push({ pathname: '/client/report', params: { client: clientId } })} />
        <ListRow icon="link" hue="tint" title={t('shares.linksTitle')} subtitle={t('shares.linksRow')}
          onPress={() => router.push({ pathname: '/client/links', params: { client: clientId } })} />
      </Section>

      <Section title={t('photos.section')} footer={t('photos.private')}>
        <ListRow first icon="photo" hue="purple" title={t('photos.open')}
          subtitle={lastPhoto ? `${t('photos.count', { count: photos.data!.length })} · ${shortDate(lastPhoto.takenOn)}` : t('photos.rowNone')}
          accessibilityLabel={`${t('photos.section')}. ${lastPhoto ? t('photos.count', { count: photos.data!.length }) : t('photos.rowNone')}`}
          onPress={() => router.push({ pathname: '/client/photos', params: { client: clientId } })} />
      </Section>

      <Section title={t('measure.section')} action={rows.length > 0 ? t('measure.add') : undefined} onAction={() => measure()} plain>
        <Card>
          {weights.length > 0 ? (
            <>
              <T variant="footnote" tone="label2" weight="600">{t('measure.weight')}</T>
              <LineChart data={weights} hue="tint" format={(v) => formatLoad(v, units)} />
              {weightChange !== null ? (
                <T variant="footnote" weight="600" tone={goodChange ? 'green' : 'orange'} style={{ marginTop: space.sm }}>
                  {weightChange <= 0 ? '▼' : '▲'} {t('clientProfile.changeSince', { load: formatLoad(Math.abs(weightChange), units), date: weights[0]!.label })}
                </T>
              ) : null}
            </>
          ) : rows.length === 0 ? (
            <EmptyState icon="ruler" title={t('measure.empty')} message={t('measure.emptyBody')} action={t('measure.addFirst')} onAction={() => measure()} />
          ) : (
            <Button label={t('measure.addFirst')} icon="plus" full onPress={() => measure()} />
          )}
        </Card>
      </Section>

      {fats.length > 0 ? (
        <Section title={t('measure.bodyFat')} plain>
          <Card><LineChart data={fats} hue="purple" format={(v) => formatBodyFat(v)} /></Card>
        </Section>
      ) : null}

      <SiteCharts series={sites} />

      {rows.length > 0 ? (
        <Section title={t('measure.history')}>
          {(everything ? rows : rows.slice(0, 10)).map((r, i) => (
            <ListRow key={r.id} first={i === 0} title={shortDate(r.measuredOn)} lines={3}
              subtitle={Object.entries(r.circumferences).map(([s, mm]) => `${siteLabel(s, t)} ${centimetres(mm)}`).join(' · ') || undefined}
              value={summary(r)} accessory="none" onPress={() => setPicked(r)} />
          ))}
          {/* A slip can be in any of them, not only the latest. */}
          {!everything && rows.length > 10 ? (
            <ListRow title={t('measure.showAll', { count: rows.length })} accessory="none" onPress={() => setEverything(true)} />
          ) : null}
        </Section>
      ) : null}
      <ActionSheet
        visible={picked !== null}
        title={picked ? shortDate(picked.measuredOn) : undefined}
        message={t('measure.removeBody')}
        onClose={() => setPicked(null)}
        actions={picked ? [
          { label: t('measure.correctAction'), icon: 'edit', onPress: () => { const { id } = picked; setPicked(null); measure(id); } },
          { label: t('measure.remove'), icon: 'trash', destructive: true, onPress: () => { void remove(picked); } },
        ] : []}
      />
    </>
  );
}

function BillingTab({ clientId, currency, onSell, onPay }: { clientId: string; currency: string; onSell: () => void; onPay: (invoiceId: string) => void }) {
  const { c } = useTheme();
  const { t, due } = useT();
  const lowBalance = useLowBalance();
  const packs = useQuery((d) => clientPackages(d, clientId), [clientId]);
  const invoices = useQuery((d) => outstandingInvoices(d, clientId), [clientId]);
  const payments = useQuery((d) => clientPayments(d, clientId), [clientId]);
  const { db, touch, syncNow } = useApp();
  const attempt = useAttempt();
  const [reversing, setReversing] = useState<ClientPayment | null>(null);

  // A payment recorded by mistake is corrected, never deleted: the books keep
  // the payment and its reversal, and the invoice is owed again.
  const reverse = (p: ClientPayment) => attempt(async () => {
    if (!db) return;
    await reversePayment(db, p.id, t('clientProfile.reverseReason'));
    touch();
    void syncNow();
  });

  const repeating = useQuery((d) => listRecurring(d, clientId), [clientId]);
  useFocusEffect(useCallback(() => { repeating.reload(); }, [repeating.reload]));
  const router = useRouter();

  return (
    <>
      <Section title={t('clientProfile.packages')} action={t('clientProfile.sell')} onAction={onSell}>
        {(packs.data ?? []).length === 0 ? (
          <ListRow first title={t('clientProfile.noPackages')} titleTone="label2" accessory="none" />
        ) : (packs.data ?? []).map((p, i) => (
          <View key={p.id} style={[{ padding: space.lg, gap: space.sm }, i > 0 && { borderTopWidth: 0.5, borderTopColor: c.separator }]}>
            <HStack justify="space-between">
              <T variant="body" weight="600" lines={1} style={{ flex: 1 }}>{p.name}</T>
              <Tag label={t(`clientProfile.packStatus.${packStatus(p.status)}`)} hue={p.status === 'active' ? 'green' : 'gray'} />
            </HStack>
            <ProgressBar value={p.creditsTotal > 0 ? (p.creditsTotal - p.creditsRemaining) / p.creditsTotal : 0} hue={p.creditsRemaining <= lowBalance ? 'orange' : 'tint'} />
            <T variant="footnote" tone="label2">
              {t('clientProfile.packLine', {
                left: p.creditsRemaining, total: p.creditsTotal, price: money(p.unitPriceMinor, p.currency || currency),
              })}
              {p.expiresAt ? ` · ${t('clientProfile.expires', { date: shortDate(p.expiresAt) })}` : ''}
            </T>
          </View>
        ))}
      </Section>

      <Section title={t('clientProfile.outstanding')}>
        {(invoices.data ?? []).length === 0 ? (
          <ListRow first icon="checkCircle" hue="green" title={t('clientProfile.paidUp')} accessory="none" />
        ) : (invoices.data ?? []).map((inv, i) => (
          <ListRow
            key={inv.id}
            first={i === 0}
            icon="invoice"
            hue={inv.dueDate && daysUntil(inv.dueDate) < 0 ? 'red' : 'orange'}
            title={inv.number ?? t('clientProfile.invoice')}
            subtitle={due(inv.dueDate) || t('invoices.noDue')}
            value={money(inv.totalMinor - inv.paidMinor, inv.currency || currency)}
            valueTone="label"
            onPress={() => onPay(inv.id)}
          />
        ))}
      </Section>

      <Section title={t('recurring.row')}>
        {(repeating.data ?? []).map((r, i) => <RecurringRow key={r.id} item={r} first={i === 0} named={false} />)}
        <ListRow first={(repeating.data ?? []).length === 0} icon="plus" title={t('recurring.addFor')}
          onPress={() => router.push({ pathname: '/recurring/edit', params: { client: clientId } })} />
      </Section>

      <Section title={t('clientProfile.payments')}>
        {(payments.data ?? []).length === 0 ? (
          <ListRow first title={t('clientProfile.noPayments')} titleTone="label2" accessory="none" />
        ) : (payments.data ?? []).map((p, i) => (
          <ListRow key={p.id} first={i === 0} icon="money" hue="green" title={money(p.amountMinor, p.currency || currency)}
            subtitle={[shortDate(p.receivedOn), p.invoiceNumber].filter(Boolean).join(' · ')} accessory="none"
            accessibilityLabel={t('clientProfile.paymentA11y', { amount: money(p.amountMinor, p.currency || currency), date: shortDate(p.receivedOn) })}
            onPress={() => setReversing(p)} />
        ))}
      </Section>

      <ActionSheet
        visible={reversing !== null}
        title={t('clientProfile.reverseTitle')}
        message={reversing
          ? t('clientProfile.reverseBody', { amount: money(reversing.amountMinor, reversing.currency || currency), date: shortDate(reversing.receivedOn) })
          : undefined}
        onClose={() => setReversing(null)}
        actions={reversing ? [{
          label: t('clientProfile.reverse'), icon: 'repeat', destructive: true,
          onPress: () => { void reverse(reversing); },
        }] : []}
      />
    </>
  );
}

/** The package states with a word of their own; a new one from the server reads as closed. */
function packStatus(status: string): 'active' | 'exhausted' | 'expired' | 'cancelled' | 'closed' {
  return status === 'active' || status === 'exhausted' || status === 'expired' || status === 'cancelled' ? status : 'closed';
}

const useStyles = makeStyles((c) => ({
  actions: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.lg, marginTop: space.xl, marginBottom: space.lg },
  quick: {
    flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 62, padding: 4,
    borderRadius: radius.md, backgroundColor: c.surface,
  },
  duo: { flexDirection: 'row', gap: space.md, marginHorizontal: space.lg, marginTop: space.lg },
  nextUp: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md,
    borderRadius: radius.md, backgroundColor: wash(c.tint, 0.08),
  },
}));
