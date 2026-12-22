/**
 * A client's tags, and the practice's list of them.
 *
 * Opened from a profile, tapping a tag puts it on the client or takes it off,
 * saved as the whole set at once so a replay cannot stack them. Opened from
 * the roster, it is the practice's list: create, rename, recolour, delete. Either way
 * a new tag can be made in place, with no signal.
 */

import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';

import { deleteTag, parseTagIds, saveTag } from '@/features/actions';
import { listTags, tagCounts, tagHue, tagNameTaken, toggleClientTag, TAG_COLOURS, type TagColour, type TagRow } from '@/features/notes';
import { useT, type TKey } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Banner, Body, Button, Field, IconButton, IconTile, ListRow, Section, tap } from '@/ui/components';
import { MultiChips } from '@/ui/notes';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

export default function TagsScreen() {
  const params = useLocalSearchParams<{ client?: string }>();
  const { db, touch, syncNow } = useApp();
  const { t } = useT();

  const tags = useQuery((d) => listTags(d), []);
  const counts = useQuery((d) => tagCounts(d), []);
  const mine = useQuery((d) => (params.client
    ? d.selectOne<{ tag_ids: string | null }>(`SELECT tag_ids FROM clients WHERE id = ?`, [params.client])
      .then((r) => parseTagIds(r?.tag_ids))
    : Promise.resolve([] as string[])), [params.client]);
  const reload = useCallback(() => { tags.reload(); counts.reload(); mine.reload(); }, [tags.reload, counts.reload, mine.reload]);
  useFocusEffect(useCallback(() => { reload(); }, [reload]));

  const attempt = useAttempt();
  const [name, setName] = useState('');
  const [colour, setColour] = useState<TagColour>('tint');
  const [taken, setTaken] = useState(false);
  const [editing, setEditing] = useState<TagRow | null>(null);
  const [menu, setMenu] = useState<TagRow | null>(null);
  const [deleting, setDeleting] = useState<TagRow | null>(null);

  const after = () => { touch(); reload(); void syncNow(); };

  const toggle = (tag: TagRow) => attempt(async () => {
    if (!db || !params.client) return;
    tap('select');
    await toggleClientTag(db, params.client, tag.id);
    after();
  });

  const edit = (tag: TagRow | null) => {
    setEditing(tag);
    setName(tag?.name ?? '');
    setColour(tag ? tagHue(tag.colour) : 'tint');
    setTaken(false);
  };

  /** Creates a tag, or renames and recolours the one being edited. */
  const save = () => attempt(async () => {
    if (!db || !name.trim()) return;
    if (tagNameTaken(tags.data ?? [], name, editing?.id)) { setTaken(true); return; }
    const id = await saveTag(db, { id: editing?.id, name, colour });
    // Made from a profile, a new tag goes straight onto the client.
    if (!editing && params.client) await toggleClientTag(db, params.client, id);
    tap('success');
    edit(null);
    after();
  });

  const remove = (tag: TagRow) => attempt(async () => {
    if (!db) return;
    await deleteTag(db, tag.id);
    if (editing?.id === tag.id) edit(null);
    after();
  });

  const list = tags.data ?? [];
  const selected = new Set(mine.data ?? []);

  // Above the list while a tag is edited, so it opens in view; below it to
  // add another.
  const form = (
    <Section title={editing ? t('tags.editTag') : t('tags.newTag')} plain>
      <Field value={name} onChangeText={(v) => { setName(v); setTaken(false); }} placeholder={t('tags.newTag')} autoCapitalize="words" />
      <View style={{ height: space.md }} />
      <MultiChips<TagColour>
        hue={colour}
        value={[colour]}
        onChange={(next) => { const pick = next.find((x) => x !== colour); if (pick) setColour(pick); }}
        options={TAG_COLOURS.map((h) => ({ value: h, label: t(`tags.colours.${h}` as TKey) }))}
      />
      {taken ? <Banner style={{ marginTop: space.md }} tone="red" message={t('tags.exists')} /> : null}
      <View style={{ height: space.md }} />
      <Button label={editing ? t('tags.save') : t('tags.create')} icon={editing ? 'check' : 'plus'} variant="tinted" full
        disabled={!name.trim()} onPress={() => { void save(); }} />
      {editing ? (
        <>
          <View style={{ height: space.sm }} />
          <Button label={t('common.cancel')} variant="gray" full onPress={() => edit(null)} />
        </>
      ) : null}
    </Section>
  );

  return (
    <>
      <Stack.Screen options={{ title: params.client ? t('tags.edit') : t('tags.manageTitle') }} />
      <Body keyboard>
        {editing ? form : null}
        <Section footer={t('tags.manageFooter')}>
          {list.length === 0 ? <ListRow first title={t('tags.none')} titleTone="label2" accessory="none" /> : null}
          {list.map((tag, i) => (
            <ListRow
              key={tag.id}
              first={i === 0}
              leading={<IconTile icon="tag" hue={tagHue(tag.colour)} />}
              title={tag.name}
              subtitle={t('tags.clients', { count: counts.data?.get(tag.id) ?? 0 })}
              accessory={params.client ? (selected.has(tag.id) ? 'check' : 'none') : 'none'}
              accessibilityLabel={params.client ? t(selected.has(tag.id) ? 'tags.onClient' : 'tags.offClient', { name: tag.name }) : undefined}
              onPress={params.client ? () => { void toggle(tag); } : () => setMenu(tag)}
              action={(
                <IconButton icon="more" label={`${t('tags.editTag')}: ${tag.name}`} variant="gray" size={34} onPress={() => setMenu(tag)} />
              )}
            />
          ))}
        </Section>

        {editing ? null : form}
      </Body>

      <ActionSheet
        visible={menu !== null}
        title={menu?.name}
        onClose={() => setMenu(null)}
        actions={menu ? [
          { label: t('tags.editTag'), icon: 'edit' as const, onPress: () => edit(menu) },
          { label: t('tags.deleteTag'), icon: 'trash' as const, destructive: true, onPress: () => setTimeout(() => setDeleting(menu), 250) },
        ] : []}
      />
      <ActionSheet
        visible={deleting !== null}
        title={deleting ? t('tags.deleteTitle', { name: deleting.name }) : undefined}
        message={t('tags.deleteBody')}
        onClose={() => setDeleting(null)}
        actions={deleting ? [{ label: t('tags.deleteTag'), icon: 'trash', destructive: true, onPress: () => { void remove(deleting); } }] : []}
      />
    </>
  );
}
