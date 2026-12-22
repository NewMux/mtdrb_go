/**
 * A programme: its shape, and who is on it.
 *
 * Programme → blocks of weeks → training days that repeat each week → the
 * exercises on each day. A four-week block repeats its days rather than
 * storing twenty-eight copies, so editing "Upper A" once changes it for every
 * week of the block.
 *
 * Also shows a gallery template read-only, with the one button that matters.
 */

import React, { useCallback, useState } from 'react';
import { TextInput, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { TEMPLATES, type ProgramTemplate } from '@/features/library';
import {
  archiveProgram, copyTemplate, dayName, duplicateProgram, newDay, programClients, totalWeeks,
  type ProgramBlock,
} from '@/features/programs';
import { useProgram } from '@/features/use-program';
import { useT } from '@/i18n';
import { shipped } from '@/i18n/library';
import { useApp, useQuery } from '@/state/app';
import { useAction, useAttempt } from '@/state/notice';
import {
  Avatar, Banner, Body, Button, Card, EmptyState, HStack, IconButton, IconTile, ListRow, Section,
  Spacer, Stepper, T, Tag, tap, VStack,
} from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { by, dateText, repRange, rest as formatRest } from '@/ui/format';
import { HeaderSide } from '@/ui/header';
import { type as typography, inputStart, makeStyles, MAX_TEXT_SCALE, space, TOUCH, useTheme } from '@/ui/theme';
import { newId } from '@/lib/id';
import { parseDay } from '@/lib/day';

export default function ProgramScreen() {
  const { id, template, fresh } = useLocalSearchParams<{ id: string; template?: string; fresh?: string }>();
  const { t } = useT();
  if (id === 'template' && template) {
    const found = TEMPLATES.find((x) => x.key === template);
    return found ? <TemplatePreview template={found} /> : <Body><EmptyState icon="info" title={t('programs.templateNotFound')} /></Body>;
  }
  return <Builder id={id} fresh={fresh === '1'} />;
}

/* ───────────────────────────── builder ───────────────────────────── */

function Builder({ id, fresh }: { id: string; fresh: boolean }) {
  const router = useRouter();
  const { db, touch } = useApp();
  const { c } = useTheme();
  const s = useStyles();
  const { t } = useT();
  const { doc, loading, update, flush } = useProgram(id);
  const clients = useQuery((d) => programClients(d, id), [id]);
  const attempt = useAttempt();
  const [menu, setMenu] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  useFocusEffect(useCallback(() => { clients.reload(); }, [clients.reload]));

  if (!doc) return <Body><EmptyState icon="programs" title={loading ? t('common.loading') : t('programs.notFound')} /></Body>;

  const setBlock = (blockId: string, change: (b: ProgramBlock) => ProgramBlock) =>
    update((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === blockId ? change(b) : b)) }));

  const addDay = (blockId: string) => {
    const block = doc.blocks.find((b) => b.id === blockId);
    if (!block) return;
    const day = newDay(dayName(block.days.length), block.days.length);
    setBlock(blockId, (b) => ({ ...b, days: [...b.days, day] }));
    tap();
    // Saved before opening, so the day editor finds it.
    setTimeout(() => {
      void attempt(async () => {
        await flush();
        router.push({ pathname: '/program/day', params: { program: id, day: day.id } });
      });
    }, 0);
  };

  const addBlock = () => {
    update((d) => ({
      ...d,
      blocks: [...d.blocks, { id: newId(), name: t('programs.defaults.block', { n: d.blocks.length + 1 }), weeks: 4, sort_order: d.blocks.length, notes: '', days: [] }],
    }));
  };

  const removeBlock = (blockId: string) => update((d) => ({ ...d, blocks: d.blocks.filter((b) => b.id !== blockId) }));

  /** Saves what is waiting, then opens the next screen, which reads it back. */
  const saveThen = (next: () => void) => { void attempt(async () => { await flush(); next(); }); };

  const duplicate = () => attempt(async () => {
    if (!db) return;
    await flush();
    const copy = await duplicateProgram(db, id);
    touch();
    if (copy) router.replace({ pathname: '/program/[id]', params: { id: copy } });
  });

  const archive = () => attempt(async () => {
    if (!db) return;
    await flush();
    await archiveProgram(db, id);
    touch();
    router.back();
  });

  const weeks = totalWeeks(doc);
  const dayCount = doc.blocks.reduce((n, b) => n + b.days.length, 0);

  return (
    <>
      <Stack.Screen options={{
        title: '',
        headerRight: () => <HeaderSide><IconButton icon="more" label={t('nav.more')} size={34} variant="gray" onPress={() => setMenu(true)} /></HeaderSide>,
      }} />
      <Body keyboard>
        <View style={{ paddingHorizontal: space.xl }}>
          <TextInput
            maxFontSizeMultiplier={MAX_TEXT_SCALE}
            accessibilityLabel={t('programs.name')}
            value={doc.name}
            onChangeText={(name) => update((d) => ({ ...d, name }))}
            placeholder={t('programs.name')}
            placeholderTextColor={c.label2}
            autoFocus={fresh}
            selectTextOnFocus={fresh}
            style={[typography.title1, { textAlign: inputStart }, { color: c.label, minHeight: TOUCH, padding: 0 }]}
          />
          <TextInput
            maxFontSizeMultiplier={MAX_TEXT_SCALE}
            accessibilityLabel={t('programs.description')}
            value={doc.description}
            onChangeText={(description) => update((d) => ({ ...d, description }))}
            placeholder={t('programs.descriptionHint')}
            placeholderTextColor={c.label2}
            multiline
            style={[typography.subhead, { textAlign: inputStart }, { color: c.label2, minHeight: TOUCH, padding: 0, marginTop: 2 }]}
          />
          <HStack gap={6} style={{ marginTop: space.md }}>
            <Tag label={t('counts.weeks', { count: weeks })} hue="tint" icon="hourglass" />
            <Tag label={t('counts.daysAWeek', { count: dayCount })} hue="indigo" icon="calendar" />
            {(clients.data ?? []).length > 0 ? <Tag label={t('programs.onIt', { count: (clients.data ?? []).length })} hue="green" icon="clients" /> : null}
          </HStack>
        </View>

        {doc.blocks.map((block, bi) => (
          <Section
            key={block.id}
            title={doc.blocks.length > 1 ? `${bi + 1}. ${block.name}` : t('programs.trainingDays')}
            action={doc.blocks.length > 1 ? t('programs.remove') : undefined}
            onAction={() => removeBlock(block.id)}
            plain
          >
            <Card padded={false}>
              <View style={s.blockHead}>
                <TextInput
                  maxFontSizeMultiplier={MAX_TEXT_SCALE}
                  accessibilityLabel={t('programs.blockName')}
                  value={block.name}
                  onChangeText={(name) => setBlock(block.id, (b) => ({ ...b, name }))}
                  style={[typography.headline, { textAlign: inputStart }, { color: c.label, flex: 1, minHeight: TOUCH, padding: 0 }]}
                />
              </View>
              <View style={{ paddingHorizontal: space.lg, paddingBottom: space.md }}>
                <Stepper
                  label={t('programs.weeks')} value={block.weeks} min={1} step={1}
                  onChange={(weeks) => setBlock(block.id, (b) => ({ ...b, weeks: Math.min(52, weeks) }))}
                />
              </View>
              {block.days.map((day) => (
                <ListRow
                  key={day.id}
                  icon="strength"
                  hue="orange"
                  title={day.name}
                  subtitle={day.prescriptions.length
                    ? day.prescriptions.map((p) => shipped(p.exercise_name ?? '')).join(t('common.listSeparator'))
                    : t('programs.noExercises')}
                  value={day.prescriptions.length ? String(day.prescriptions.length) : undefined}
                  onPress={() => { saveThen(() => router.push({ pathname: '/program/day', params: { program: id, day: day.id } })); }}
                />
              ))}
              <ListRow icon="plus" hue="tint" title={t('programs.addDay')} titleTone="tint" accessory="none" onPress={() => addDay(block.id)} />
            </Card>
            <T variant="footnote" tone="label2" style={{ marginTop: space.sm, paddingHorizontal: space.lg }}>
              {block.days.length
                ? t('programs.repeats', { count: block.days.length, weeks: t('counts.weeks', { count: block.weeks }) })
                : t('programs.addDaysHint')}
            </T>
          </Section>
        ))}

        <View style={{ paddingHorizontal: space.lg, marginTop: space.lg }}>
          <Button label={t('programs.addBlock')} icon="layers" variant="gray" full onPress={addBlock} />
        </View>

        <Section title={t('programs.clients')} action={t('programs.assign')} onAction={() => { saveThen(() => router.push({ pathname: '/program/assign', params: { program: id } })); }}>
          {(clients.data ?? []).length === 0 ? (
            <ListRow first icon="personAdd" hue="green" title={t('programs.assignTo')} titleTone="tint" accessory="none"
              onPress={() => { saveThen(() => router.push({ pathname: '/program/assign', params: { program: id } })); }} />
          ) : (clients.data ?? []).map((cl, i) => (
            <ListRow key={cl.id} first={i === 0} leading={<Avatar name={cl.fullName} size={32} />} title={cl.fullName}
              subtitle={t('programs.since', { date: dateText(parseDay(cl.startsOn), { day: 'numeric', month: 'short' }) })}
              onPress={() => router.push({ pathname: '/client/[id]', params: { id: cl.id } })} />
          ))}
        </Section>
        <Spacer />
      </Body>

      <ActionSheet
        visible={menu}
        title={doc.name}
        onClose={() => setMenu(false)}
        actions={[
          { label: t('programs.duplicate'), icon: 'copy', onPress: () => { void duplicate(); } },
          { label: t('programs.archive'), icon: 'trash', destructive: true, onPress: () => setTimeout(() => setConfirmArchive(true), 250) },
        ]}
      />
      <ActionSheet
        visible={confirmArchive}
        title={t('programs.archiveTitle')}
        message={(clients.data ?? []).length ? t('programs.archiveInUse') : t('programs.archiveUnused')}
        onClose={() => setConfirmArchive(false)}
        actions={[{ label: t('programs.archiveAction'), destructive: true, onPress: () => { void archive(); } }]}
      />
    </>
  );
}

/* ───────────────────────────── template ───────────────────────────── */

function TemplatePreview({ template }: { template: ProgramTemplate }) {
  const router = useRouter();
  const { db, touch } = useApp();
  const { t } = useT();
  const { busy, run } = useAction();
  const [skipped, setSkipped] = useState<string[]>([]);

  const use = () => run(async () => {
    if (!db) return;
    const result = await copyTemplate(db, template);
    touch();
    if (result.skipped.length) setSkipped(result.skipped);
    router.replace({ pathname: '/program/[id]', params: { id: result.id } });
  });

  const exercises = template.days.reduce((n, d) => n + d.exercises.length, 0);

  return (
    <>
      <Stack.Screen options={{ title: '' }} />
      <Body>
        <VStack align="center" gap={space.sm} style={{ paddingHorizontal: space.xl }}>
          <IconTile icon={template.icon} hue={template.hue} size={72} />
          <Spacer size={space.xs} />
          <T variant="title1" align="center">{shipped(template.name)}</T>
          <HStack gap={6}>
            <Tag label={shipped(template.goal)} hue={template.hue} />
            <Tag label={shipped(template.level)} hue="gray" />
          </HStack>
          <T variant="body" tone="label2" align="center" style={{ marginTop: space.xs }}>{shipped(template.summary)}</T>
        </VStack>

        <View style={{ flexDirection: 'row', gap: space.md, marginHorizontal: space.lg, marginTop: space.xl }}>
          {[
            { k: `${template.daysPerWeek}×`, v: t('programs.perWeekLabel') },
            { k: String(template.weeks), v: t('programs.weeksLabel', { count: template.weeks }) },
            { k: String(exercises), v: t('programs.exercisesLabel', { count: exercises }) },
          ].map((m) => (
            <Card key={m.v} style={{ flex: 1, alignItems: 'center' }}>
              <T variant="metricSmall">{m.k}</T>
              <T variant="footnote" tone="label2">{m.v}</T>
            </Card>
          ))}
        </View>

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
          <Button label={t('programs.use')} icon="copy" variant="filled" full busy={busy} onPress={() => { void use(); }} />
          <T variant="footnote" tone="label2" align="center" style={{ marginTop: space.sm }}>
            {t('programs.useHint')}
          </T>
        </View>
        {skipped.length ? <Banner style={{ margin: space.lg }} tone="orange" message={t('programs.skipped', { names: skipped.map(shipped).join(t('common.listSeparator')) })} /> : null}

        {template.days.map((day) => (
          <Section key={day.name} title={shipped(day.name)}>
            {day.exercises.map((e, i) => (
              <ListRow
                key={`${e.name}-${i}`}
                first={i === 0}
                leading={e.superset ? <Tag label={`${e.superset}${day.exercises.filter((x, j) => x.superset === e.superset && j <= i).length}`} hue="purple" /> : undefined}
                title={shipped(e.name)}
                subtitle={[
                  by(e.sets, repRange(e.reps[0], e.reps[1])),
                  e.rpe ? t('programs.rpe', { value: e.rpe }) : null,
                  e.rest ? t('programs.rest', { time: formatRest(e.rest) }) : null,
                  e.notes ? shipped(e.notes) : null,
                ].filter(Boolean).join(' · ')}
                accessory="none"
              />
            ))}
          </Section>
        ))}
        <Spacer />
      </Body>
    </>
  );
}

const useStyles = makeStyles(() => ({
  blockHead: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.md },
}));
