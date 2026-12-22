/**
 * Programs: the trainer's own, and the gallery to start from.
 *
 * Writing a programme from a blank page is the slow part of coaching, so the
 * gallery sits one segment away. Using a template copies it into "My
 * Programs" as an ordinary programme, ready to edit and assign.
 */

import React, { useCallback, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { TEMPLATES, type ProgramTemplate } from '@/features/library';
import { emptyProgram, listPrograms, saveProgram } from '@/features/programs';
import { useT } from '@/i18n';
import { shipped } from '@/i18n/library';
import { useApp, useQuery } from '@/state/app';
import { useAction } from '@/state/notice';
import {
  Card, EmptyState, HStack, IconButton, IconTile, ListRow, Page, Section, Segmented, Spacer, T, Tag, tap, VStack,
} from '@/ui/components';
import { Icon } from '@/ui/icon';
import { inTab } from '@/ui/screen';
import { SyncBadge } from '@/ui/sync-badge';
import { makeStyles, radius, space, useTheme, wash } from '@/ui/theme';

export default inTab(ProgramsScreen);

function ProgramsScreen() {
  const router = useRouter();
  const { db, touch } = useApp();
  const { t } = useT();
  const { run } = useAction();
  const [tab, setTab] = useState<'mine' | 'templates'>('mine');

  const programs = useQuery((database) => listPrograms(database), []);
  useFocusEffect(useCallback(() => { programs.reload(); }, [programs.reload]));

  const create = () => run(async () => {
    if (!db) return;
    const doc = emptyProgram();
    await saveProgram(db, doc);
    touch();
    router.push({ pathname: '/program/[id]', params: { id: doc.id, fresh: '1' } });
  });

  const mine = programs.data ?? [];

  return (
    <Page
      title={t('nav.programs')}
      eyebrow={`${t('counts.programs', { count: mine.length })} · ${t('counts.templates', { count: TEMPLATES.length })}`}
      trailing={
        <>
          <SyncBadge />
          <IconButton icon="plus" label={t('programs.newProgram')} onPress={() => { void create(); }} />
        </>
      }
    >
      <View style={{ paddingHorizontal: space.lg }}>
        <Segmented
          options={[{ value: 'mine', label: t('programs.mine') }, { value: 'templates', label: t('programs.templates') }] as const}
          value={tab}
          onChange={setTab}
        />
      </View>

      {tab === 'mine' ? (
        mine.length === 0 ? (
          <Section plain>
            <Card>
              <EmptyState
                icon="programs"
                title={t('programs.emptyTitle')}
                message={t('programs.emptyBody')}
                action={t('programs.browse')}
                onAction={() => setTab('templates')}
              />
            </Card>
          </Section>
        ) : (
          <Section>
            {mine.map((p, i) => (
              <ListRow
                key={p.id}
                first={i === 0}
                icon="programs"
                hue="tint"
                title={p.name}
                subtitle={[
                  t('counts.weeks', { count: p.weeks }),
                  t('counts.days', { count: p.days }),
                  t('counts.exercises', { count: p.exercises }),
                ].join(' · ')}
                trailing={p.clients > 0 ? <Tag label={t('counts.clients', { count: p.clients })} hue="green" /> : undefined}
                onPress={() => router.push({ pathname: '/program/[id]', params: { id: p.id } })}
              />
            ))}
          </Section>
        )
      ) : (
        <Section plain footer={t('programs.templatesFooter')}>
          <VStack gap={space.md}>
            {TEMPLATES.map((x) => (
              <TemplateCard
                key={x.key}
                template={x}
                onPress={() => router.push({ pathname: '/program/[id]', params: { id: 'template', template: x.key } })}
              />
            ))}
          </VStack>
        </Section>
      )}

      <Section title={t('programs.library')}>
        <ListRow
          first
          icon="list"
          hue="indigo"
          title={t('programs.exerciseLibrary')}
          subtitle={t('programs.exerciseLibraryHint')}
          onPress={() => router.push('/exercises')}
        />
      </Section>
      <Spacer />
    </Page>
  );
}

function TemplateCard({ template, onPress }: { template: ProgramTemplate; onPress: () => void }) {
  const { c } = useTheme();
  const s = useStyles();
  const { t } = useT();
  const color = (c as unknown as Record<string, string>)[template.hue]!;
  const exercises = template.days.reduce((n, d) => n + d.exercises.length, 0);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[template.name, template.level, template.goal].map(shipped).join(t('common.listSeparator'))}
      onPress={() => { tap(); onPress(); }}
      style={({ pressed }) => [s.card, pressed && { opacity: 0.8, transform: [{ scale: 0.985 }] }]}
    >
      <View style={[s.band, { backgroundColor: wash(color, c.scheme === 'dark' ? 0.22 : 0.12) }]}>
        <IconTile icon={template.icon} hue={template.hue} size={44} />
        <VStack gap={2} style={{ flex: 1 }}>
          <T variant="headline">{shipped(template.name)}</T>
          <HStack gap={6} wrap>
            <Tag label={shipped(template.goal)} hue={template.hue} />
            <Tag label={shipped(template.level)} hue="gray" />
          </HStack>
        </VStack>
        <Icon name="chevronRight" size={14} color={c.label3} weight="bold" />
      </View>
      <View style={s.body}>
        <T variant="subhead" tone="label2" lines={2}>{shipped(template.summary)}</T>
        <HStack gap={space.lg} style={{ marginTop: space.md }}>
          <Meta icon="calendar" label={t('programs.perWeek', { count: template.daysPerWeek })} />
          <Meta icon="hourglass" label={t('counts.weeks', { count: template.weeks })} />
          <Meta icon="list" label={t('counts.exercises', { count: exercises })} />
        </HStack>
      </View>
    </Pressable>
  );
}

function Meta({ icon, label }: { icon: 'calendar' | 'hourglass' | 'list'; label: string }) {
  const { c } = useTheme();
  return (
    <HStack gap={4}>
      <Icon name={icon} size={13} color={c.label2} />
      <T variant="footnote" tone="label2">{label}</T>
    </HStack>
  );
}

const useStyles = makeStyles((c) => ({
  card: { backgroundColor: c.surface, borderRadius: radius.lg, overflow: 'hidden' },
  band: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  body: { paddingHorizontal: space.lg, paddingBottom: space.lg, paddingTop: space.md },
}));
