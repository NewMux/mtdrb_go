/**
 * The roster.
 *
 * Searchable because a trainer with sixty clients looks people up by whatever
 * they remember — a first name, a phone number, the email they booked with.
 * Filterable because the questions a trainer asks of the whole roster are few
 * and fixed: who is running low, who has gone quiet, who has no plan. People
 * who have left are archived, not deleted: hidden from every view but their
 * own, where they can be found and brought back. The practice's own groupings
 * (VIP, Semi-private, Rehab) are tags, and a second row of chips filters by
 * them on top of whichever question is being asked.
 */

import React, { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { parseTagIds } from '@/features/actions';
import { listTags, tagHue } from '@/features/notes';
import { rosterOverview, type RosterClient } from '@/features/queries';
import { daysUntil, ltr, useT, type I18n } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import {
  Avatar, Card, ChipBar, EmptyState, IconButton, ListRow, Page, SearchField, Section, Spacer, T, Tag,
} from '@/ui/components';
import { inTab } from '@/ui/screen';
import { SyncBadge } from '@/ui/sync-badge';
import { shortDate } from '@/ui/format';
import { useInactiveAfter, useLowBalance } from '@/ui/settings';
import { space } from '@/ui/theme';

type Filter = 'all' | 'low' | 'quiet' | 'noplan' | 'archived';

export default inTab(ClientsScreen);

function ClientsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ filter?: Filter }>();
  const { sync } = useApp();
  const { t } = useT();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>(params.filter ?? 'all');
  const [tag, setTag] = useState<string>('any');

  const lowBalance = useLowBalance();
  const inactiveAfter = useInactiveAfter();
  const clients = useQuery((db) => rosterOverview(db, search, { includeArchived: true }), [search]);
  const tags = useQuery((db) => listTags(db), []);
  useFocusEffect(useCallback(() => { clients.reload(); tags.reload(); }, [clients.reload, tags.reload]));
  const tagById = useMemo(() => new Map((tags.data ?? []).map((x) => [x.id, x])), [tags.data]);
  // A tag removed on another device stops filtering rather than emptying the list.
  const activeTag = tag !== 'any' && tagById.has(tag) ? tag : 'any';

  const everyone = clients.data ?? [];
  const all = useMemo(() => everyone.filter((c) => c.status !== 'archived'), [everyone]);
  const archived = useMemo(() => everyone.filter((c) => c.status === 'archived'), [everyone]);
  const counts = useMemo(() => ({
    low: all.filter((c) => isLow(c, lowBalance)).length,
    quiet: all.filter((c) => isQuiet(c, inactiveAfter)).length,
    noplan: all.filter((c) => !c.programName).length,
  }), [all, lowBalance, inactiveAfter]);

  const tagged = (c: RosterClient) => activeTag === 'any' || parseTagIds(c.tagIds).includes(activeTag);
  const rows = (filter === 'archived' ? archived : all.filter((c) =>
    filter === 'low' ? isLow(c, lowBalance) : filter === 'quiet' ? isQuiet(c, inactiveAfter) : filter === 'noplan' ? !c.programName : true))
    .filter(tagged);

  return (
    <Page
      title={t('nav.clients')}
      eyebrow={t('roster.onRoster', { count: all.length })}
      keyboard
      trailing={
        <>
          <SyncBadge />
          <IconButton icon="tag" label={t('tags.manageTitle')} onPress={() => router.push('/client/tags')} />
          <IconButton icon="personAdd" label={t('nav.addClient')} onPress={() => router.push('/client/new')} />
        </>
      }
    >
      <View style={{ paddingHorizontal: space.lg }}>
        <SearchField value={search} onChangeText={setSearch} placeholder={t('roster.searchHint')} />
      </View>
      <Spacer size={space.md} />
      <ChipBar
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: t('roster.all'), count: all.length },
          { value: 'low', label: t('roster.low'), count: counts.low },
          { value: 'quiet', label: t('roster.quiet'), count: counts.quiet },
          { value: 'noplan', label: t('roster.noProgram'), count: counts.noplan },
          ...(archived.length > 0 || filter === 'archived'
            ? [{ value: 'archived' as const, label: t('editClient.statuses.archived'), count: archived.length }]
            : []),
        ]}
      />
      {(tags.data ?? []).length > 0 ? (
        <>
          <Spacer size={space.sm} />
          <ChipBar
            value={activeTag}
            onChange={setTag}
            options={[
              { value: 'any', label: t('tags.title') },
              ...(tags.data ?? []).map((x) => ({
                value: x.id, label: x.name,
                count: (filter === 'archived' ? archived : all).filter((c) => parseTagIds(c.tagIds).includes(x.id)).length,
              })),
            ]}
          />
        </>
      ) : null}

      {rows.length === 0 ? (
        <Section plain>
          <Card>
            <EmptyState
              icon={search ? 'search' : 'clients'}
              title={search ? t('roster.nobodyMatches') : activeTag !== 'any' ? t('tags.nobodyTitle') : filter === 'all' ? t('roster.emptyTitle') : t('roster.nobodyHere')}
              message={search ? t('roster.nobodyMatchesBody')
                : activeTag !== 'any' ? t('tags.nobodyBody', { name: tagById.get(activeTag)?.name ?? '' })
                : filter === 'all' ? t('roster.emptyBody')
                : t('roster.nobodyHereBody')}
              action={filter === 'all' && activeTag === 'any' && !search ? t('roster.add') : undefined}
              onAction={() => router.push('/client/new')}
            />
          </Card>
        </Section>
      ) : (
        <Section>
          {rows.map((client, i) => (
            <ListRow
              key={client.id}
              first={i === 0}
              leading={<Avatar name={client.fullName} size={40} />}
              title={client.fullName}
              subtitle={client.status === 'paused' ? `${t('editClient.statuses.paused')} · ${describe(client, t)}` : describe(client, t)}
              trailing={client.status === 'archived' ? undefined : (
                <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center' }}>
                  {parseTagIds(client.tagIds).map((id) => tagById.get(id)).filter((x) => x !== undefined).slice(0, 2).map((x) => (
                    <Tag key={x.id} label={x.name} hue={tagHue(x.colour)} />
                  ))}
                  <CreditTag credits={client.creditsRemaining} low={lowBalance} />
                </View>
              )}
              onPress={() => router.push({ pathname: '/client/[id]', params: { id: client.id } })}
            />
          ))}
        </Section>
      )}

      {sync.offline ? (
        <T variant="footnote" tone="label2" align="center" style={{ marginTop: space.lg, paddingHorizontal: space.xxl }}>
          {t('roster.offline')}
        </T>
      ) : null}
    </Page>
  );
}

function isLow(c: RosterClient, threshold: number) { return c.creditsRemaining <= threshold; }

/** The same clients the "hasn't trained" nudge is about, counted in days on the wall. */
function isQuiet(c: RosterClient, inactiveAfter: number) {
  if (c.nextSession) return false;
  if (!c.lastTrained) return false;
  return -daysUntil(c.lastTrained) >= inactiveAfter;
}

function describe(c: RosterClient, t: I18n['t']): string {
  const parts: string[] = [];
  if (c.programName) parts.push(c.programName);
  if (c.nextSession) parts.push(t('roster.next', { date: shortDate(c.nextSession) }));
  else if (c.lastTrained) parts.push(t('roster.lastTrained', { date: shortDate(c.lastTrained) }));
  return parts.join(' · ') || c.email || ltr(c.phone ?? '') || t('roster.newClient');
}

/** A negative balance is a real state — an overdrawn client — and is shown as one. */
function CreditTag({ credits, low }: { credits: number; low: number }) {
  if (credits < 0) return <Tag label={ltr(String(credits))} hue="red" />;
  if (credits === 0) return <Tag label="0" hue="red" />;
  if (credits <= low) return <Tag label={String(credits)} hue="orange" />;
  return <Tag label={String(credits)} hue="gray" />;
}
