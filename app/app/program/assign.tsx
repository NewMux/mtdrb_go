/**
 * Putting a client on a programme.
 *
 * Reached from either end — a programme looking for clients, or a client
 * looking for a programme — so it lists whichever side is missing.
 * Assigning replaces whatever the client was following; a client follows one
 * plan at a time.
 *
 * With a client chosen, the starter programmes that suit their goals are
 * offered first (fat loss for a weight-loss goal, Engine Builder for a run).
 * Offered, never chosen for them: a template is copied into the trainer's
 * programmes only when it is the one they assign.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { goalTitle, listGoals, suggestedTemplates } from '@/features/goals';
import { programWarnings, templateWarnings } from '@/features/notes';
import { assignProgram, copyTemplate, listPrograms } from '@/features/programs';
import { useT } from '@/i18n';
import { shipped } from '@/i18n/library';
import { rosterOverview } from '@/features/queries';
import { useApp, useQuery } from '@/state/app';
import { useAction } from '@/state/notice';
import { Avatar, Banner, Body, Button, EmptyState, ListRow, Section, Segmented, T, tap } from '@/ui/components';
import { space } from '@/ui/theme';

function nextMonday(): Date {
  const d = new Date();
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  return d;
}

export default function AssignScreen() {
  const params = useLocalSearchParams<{ program?: string; client?: string }>();
  const { db, touch, syncNow } = useApp();
  const router = useRouter();
  const { t } = useT();
  const [programId, setProgramId] = useState(params.program ?? null);
  const [templateKey, setTemplateKey] = useState<string | null>(null);
  const [clientId, setClientId] = useState(params.client ?? null);
  const [start, setStart] = useState<'today' | 'monday'>('today');
  const { busy, run } = useAction();

  const programs = useQuery((d) => listPrograms(d), []);
  const clients = useQuery((d) => rosterOverview(d), []);

  const goals = useQuery((d) => (clientId ? listGoals(d, clientId) : Promise.resolve([])), [clientId]);
  const activeGoals = (goals.data ?? []).filter((g) => g.status === 'active');
  const suggestions = params.program ? [] : suggestedTemplates(activeGoals.map((g) => g.kind)).slice(0, 3);
  const template = suggestions.find((x) => x.key === templateKey);

  // Warned, never blocked: what in this plan the client's injuries rule out.
  const flagged = useQuery((d) => (!clientId ? Promise.resolve([])
    : template ? templateWarnings(d, clientId, template)
      : programId ? programWarnings(d, clientId, programId) : Promise.resolve([])), [clientId, programId, template?.key]);
  const program = (programs.data ?? []).find((p) => p.id === programId);
  const client = (clients.data ?? []).find((c) => c.id === clientId);

  const assign = () => run(async () => {
    if (!db || (!programId && !template) || !clientId) return;
    // A suggested template becomes one of the trainer's programmes only now,
    // when it is the one being assigned.
    const id = template ? (await copyTemplate(db, template)).id : programId!;
    await assignProgram(db, id, clientId, start === 'today' ? new Date() : nextMonday());
    tap('success');
    touch();
    void syncNow();
    router.back();
  });

  return (
    <>
      <Stack.Screen options={{ title: t('titles.assign') }} />
      <Body>
        {suggestions.length > 0 ? (
          <Section
            title={t('goals.suggestedTitle')}
            footer={t('goals.suggestedFooter', { goals: activeGoals.map((g) => goalTitle(g)).join(t('common.listSeparator')) })}
          >
            {suggestions.map((x, i) => (
              <ListRow key={x.key} first={i === 0} icon={x.icon} hue={x.hue} title={shipped(x.name)}
                subtitle={[shipped(x.goal), t('counts.weeks', { count: x.weeks }), t('counts.daysAWeek', { count: x.daysPerWeek })].join(' · ')}
                accessory={x.key === templateKey ? 'check' : 'none'}
                onPress={() => { setTemplateKey(x.key); setProgramId(null); }} />
            ))}
          </Section>
        ) : null}

        {!params.program ? (
          <Section title={t('assign.program')}>
            {(programs.data ?? []).length === 0 ? (
              <EmptyState icon="programs" title={t('programs.emptyTitle')} message={t('assign.emptyBody')} />
            ) : (programs.data ?? []).map((p, i) => (
              <ListRow key={p.id} first={i === 0} icon="programs" hue="tint" title={p.name}
                subtitle={`${t('counts.weeks', { count: p.weeks })} · ${t('counts.days', { count: p.days })}`} accessory={p.id === programId ? 'check' : 'none'}
                onPress={() => { setProgramId(p.id); setTemplateKey(null); }} />
            ))}
          </Section>
        ) : null}

        {!params.client ? (
          <Section title={t('assign.client')} footer={t('assign.clientFooter')}>
            {(clients.data ?? []).map((c, i) => (
              <ListRow key={c.id} first={i === 0} leading={<Avatar name={c.fullName} size={32} />} title={c.fullName}
                subtitle={c.programName ? t('assign.on', { name: c.programName }) : t('roster.noProgram')}
                accessory={c.id === clientId ? 'check' : 'none'} onPress={() => setClientId(c.id)} />
            ))}
          </Section>
        ) : null}

        <Section title={t('assign.starting')} plain>
          <Segmented options={[{ value: 'today', label: t('assign.today') }, { value: 'monday', label: t('assign.monday') }] as const} value={start} onChange={setStart} />
        </Section>

        {(flagged.data ?? []).length > 0 ? (
          <Banner
            style={{ marginHorizontal: space.lg, marginTop: space.lg }}
            tone="red"
            icon="bandage"
            title={t('injuries.planWarning', { count: (flagged.data ?? []).length })}
            message={`${(flagged.data ?? []).map(shipped).join(t('common.listSeparator'))}. ${t('injuries.swapHint')}`}
          />
        ) : null}

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.sm }}>
          {(program || template) && client ? (
            <T variant="subhead" tone="label2" align="center">
              {t('assign.summary', { client: client.fullName, program: program?.name ?? shipped(template?.name ?? '') })}
            </T>
          ) : null}
          <Button label={t('programs.assign')} variant="filled" full busy={busy} disabled={(!programId && !template) || !clientId} onPress={() => { void assign(); }} />
        </View>
      </Body>
    </>
  );
}
