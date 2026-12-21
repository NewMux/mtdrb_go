/**
 * A client's tags, and the practice's list of them.
 *
 * Opened from a profile, tapping a tag puts it on the client or takes it off,
 * saved as the whole set at once so a replay cannot stack them. Opened from
 * the roster, it is the practice's list: create, recolour, delete. Either way
 * a new tag can be made in place, with no signal.
 */

import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';

import { deleteTag, parseTagIds, saveTag, setClientTags } from '@/features/actions';
import { listTags, tagCounts, tagHue, tagNameTaken, TAG_COLOURS, type TagColour, type TagRow } from '@/features/notes';
import { useT, type TKey } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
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

  const [name, setName] = useState('');
  const [colour, setColour] = useState<TagColour>('tint');
  const [taken, setTaken] = useState(false);
  const [menu, setMenu] = useState<TagRow | null>(null);
  const [deleting, setDeleting] = useState<TagRow | null>(null);

  const after = () => { touch(); reload(); void syncNow(); };

  const toggle = async (tag: TagRow) => {
    if (!db || !params.client) return;
    const current = mine.data ?? [];
    const next = current.includes(tag.id) ? current.filter((x) => x !== tag.id) : [...current, tag.id];
    tap('select');
    await setClientTags(db, params.client, next);
    after();
  };

  const create = async () => {
    if (!db || !name.trim()) return;
    if (tagNameTaken(tags.data ?? [], name)) { setTaken(true); return; }
    const id = await saveTag(db, { name, colour });
    // Made from a profile, a new tag goes straight onto the client.
    if (params.client) await setClientTags(db, params.client, [...(mine.data ?? []), id]);
    tap('success');
    setName('');
    after();
  };

  const recolour = async (tag: TagRow, next: TagColour) => {
    if (!db) return;
    await saveTag(db, { id: tag.id, name: tag.name, colour: next });
    after();
  };

  const remove = async (tag: TagRow) => {
    if (!db) return;
    await deleteTag(db, tag.id);
    after();
  };

  const list = tags.data ?? [];
  const selected = new Set(mine.data ?? []);

  return (
    <>
      <Stack.Screen options={{ title: params.client ? t('tags.edit') : t('tags.manageTitle') }} />
      <Body keyboard>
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
              accessibilityLabel={tag.name}
              onPress={params.client ? () => { void toggle(tag); } : () => setMenu(tag)}
              trailing={(
                <IconButton icon="more" label={`${t('tags.edit')}: ${tag.name}`} variant="gray" size={34} onPress={() => setMenu(tag)} />
              )}
            />
          ))}
        </Section>

        <Section title={t('tags.newTag')} plain>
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
          <Button label={t('tags.create')} icon="plus" variant="tinted" full disabled={!name.trim()} onPress={() => { void create(); }} />
        </Section>
      </Body>

      <ActionSheet
        visible={menu !== null}
        title={menu?.name}
        onClose={() => setMenu(null)}
        actions={menu ? [
          ...TAG_COLOURS.filter((h) => h !== tagHue(menu.colour)).slice(0, 5).map((h) => ({
            label: `${t('tags.colour')}: ${t(`tags.colours.${h}` as TKey)}`, icon: 'tag' as const, hue: h,
            onPress: () => { void recolour(menu, h); },
          })),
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
