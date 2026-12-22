/**
 * Editing a client: contact details, emergency contact, status, and how
 * they are billed.
 *
 * A mistyped phone number used to be permanent, and with it every WhatsApp
 * and SMS reminder. Save sends only the fields that changed (an emptied field
 * clears it), so an edit here does not undo one made to another field on
 * another device; profile edits are last-write-wins per field (ADR 0004).
 *
 * Archiving is a status, not a deletion: the client leaves the roster, the
 * nudges and the booking pickers, and keeps their history, because their
 * sessions and invoices are in the books.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { setClientArchived, updateClient, type ClientPatch } from '@/features/actions';
import { birthInput, parseBirthDate } from '@/features/intake';
import { clientDetail, emailInUse, type ClientDetail } from '@/features/queries';
import { useT } from '@/i18n';
import { useApp } from '@/state/app';
import { useAction, useAttempt, useLoad } from '@/state/notice';
import { Banner, Body, Button, FieldRow, ListRow, Section, Segmented, Spacer, T } from '@/ui/components';
import { moneyInput, parseMoney } from '@/ui/format';
import { useIsOwner } from '@/ui/settings';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

type Status = NonNullable<ClientPatch['status']>;
type Overdraft = 'default' | 'allow' | 'deny';
type Reads = 'default' | 'en' | 'ar';

interface Form {
  fullName: string; phone: string; email: string; birth: string;
  emergencyName: string; emergencyPhone: string;
  status: Status; rate: string; overdraft: Overdraft; language: Reads;
}

function formOf(c: ClientDetail, currency: string): Form {
  return {
    fullName: c.fullName, phone: c.phone ?? '', email: c.email ?? '',
    birth: birthInput(c.dateOfBirth),
    emergencyName: c.emergencyContactName ?? '', emergencyPhone: c.emergencyContactPhone ?? '',
    status: (['lead', 'active', 'paused', 'archived'].includes(c.status) ? c.status : 'active') as Status,
    rate: c.defaultRateMinor === null ? '' : moneyInput(c.defaultRateMinor, currency),
    overdraft: c.allowOverdraft === null ? 'default' : c.allowOverdraft ? 'allow' : 'deny',
    language: c.language ?? 'default',
  };
}

export default function EditClientScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { db, account, touch, syncNow } = useApp();
  const { t } = useT();
  const router = useRouter();
  const owner = useIsOwner();
  const currency = account?.currency ?? 'EUR';

  const [original, setOriginal] = useState<Form | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const { busy, run } = useAction();
  const attempt = useAttempt();
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLoad(async () => {
    if (!db || !id) return;
    const c = await clientDetail(db, id);
    if (!c) return;
    const f = formOf(c, currency);
    setOriginal(f);
    setForm(f);
  }, [db, id, currency]);

  if (!form || !original) return <Body><Spacer /></Body>;

  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const birth = parseBirthDate(form.birth);
  const rate = form.rate.trim() === '' ? undefined : parseMoney(form.rate, currency);
  const nameOk = form.fullName.trim() !== '';
  const valid = nameOk && birth !== null && rate !== null && (rate === undefined || rate >= 0);

  const patchOf = (f: Form): ClientPatch => {
    const changed = (k: keyof Form) => f[k].trim() !== original[k].trim();
    const p: ClientPatch = {};
    if (changed('fullName')) p.fullName = f.fullName.trim();
    if (changed('phone')) p.phone = f.phone.trim() || null;
    if (changed('email')) p.email = f.email.trim() || null;
    if (changed('birth')) p.dateOfBirth = birth ?? null;
    if (changed('emergencyName')) p.emergencyContactName = f.emergencyName.trim() || null;
    if (changed('emergencyPhone')) p.emergencyContactPhone = f.emergencyPhone.trim() || null;
    if (changed('status')) p.status = f.status;
    if (changed('rate')) p.defaultRateMinor = rate ?? null;
    if (changed('overdraft')) p.allowOverdraft = f.overdraft === 'default' ? null : f.overdraft === 'allow';
    if (changed('language')) p.language = f.language === 'default' ? null : f.language;
    return p;
  };

  const save = () => run(async () => {
    if (!db || !valid) return;
    const patch = patchOf(form);
    setError(null);
    if (patch.email && await emailInUse(db, patch.email, id)) {
      setError(t('editClient.emailTaken'));
      return;
    }
    if (Object.keys(patch).length > 0) {
      await updateClient(db, id, patch);
      touch();
      void syncNow();
    }
    router.back();
  });

  // Archiving and bringing back change the status alone: a half-typed field
  // elsewhere on the form must neither block it nor ride along with it.
  const setArchived = (archived: boolean) => attempt(async () => {
    if (!db) return;
    setConfirmArchive(false);
    await setClientArchived(db, id, archived);
    touch();
    void syncNow();
    router.back();
  });

  const statuses = (['active', 'paused', 'lead', 'archived'] as const).map((value) => ({ value, label: t(`editClient.statuses.${value}`) }));
  const overdrafts = (['default', 'allow', 'deny'] as const).map((value) => ({ value, label: t(`editClient.overdraftOptions.${value}`) }));

  const languages = (['default', 'en', 'ar'] as const).map((value) => ({ value, label: t(`editClient.languages.${value}`) }));

  return (
    <Body keyboard>
      <Section title={t('editClient.details')}>
        <FieldRow first label={t('intake.contact.name')} value={form.fullName} onChangeText={(fullName) => set({ fullName })} autoCapitalize="words" placeholder={t('intake.contact.required')} />
        <FieldRow label={t('intake.contact.phone')} value={form.phone} onChangeText={(phone) => set({ phone })} keyboardType="phone-pad" figures placeholder={t('intake.contact.phoneHint')} />
        <FieldRow label={t('intake.contact.email')} value={form.email} onChangeText={(email) => set({ email })} keyboardType="email-address" autoCapitalize="none" placeholder={t('intake.contact.emailHint')} />
        <FieldRow label={t('intake.contact.birth')} value={form.birth} onChangeText={(b) => set({ birth: b })} keyboardType="numbers-and-punctuation" autoCapitalize="none" placeholder={t('intake.contact.birthHint')} />
      </Section>
      {!nameOk ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('editClient.nameRequired')}</T> : null}
      {birth === null ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('intake.contact.birthInvalid')}</T> : null}

      <Section title={t('intake.contact.emergency')} footer={t('intake.contact.emergencyFooter')}>
        <FieldRow first label={t('intake.contact.emergencyName')} value={form.emergencyName} onChangeText={(emergencyName) => set({ emergencyName })} autoCapitalize="words" />
        <FieldRow label={t('intake.contact.emergencyPhone')} value={form.emergencyPhone} onChangeText={(emergencyPhone) => set({ emergencyPhone })} keyboardType="phone-pad" figures />
      </Section>

      <Section title={t('editClient.language')} plain footer={t('editClient.languageFooter')}>
        <Segmented options={languages} value={form.language} onChange={(language) => set({ language })} />
      </Section>

      <Section title={t('editClient.status')} plain footer={t('editClient.statusFooter')}>
        <Segmented options={statuses} value={form.status} onChange={(status) => set({ status })} />
      </Section>

      <Section title={t('editClient.billing')}>
        <FieldRow first label={t('editClient.rate')} value={form.rate} onChangeText={(r) => set({ rate: r })} keyboardType="decimal-pad" placeholder={t('editClient.rateHint')} suffix={currency} />
      </Section>
      {rate === null ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('editClient.rateInvalid')}</T> : null}
      <Section title={t('editClient.overdraft')} plain footer={t('editClient.overdraftFooter')}>
        <Segmented options={overdrafts} value={form.overdraft} onChange={(overdraft) => set({ overdraft })} />
      </Section>

      {error ? <Banner style={{ marginHorizontal: space.lg, marginTop: space.xl }} tone="red" message={error} /> : null}

      {original.status === 'archived' ? (
        <Banner style={{ marginHorizontal: space.lg, marginTop: space.xl }} tone="gray" icon="lock" message={t('editClient.archivedBanner')} />
      ) : null}

      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
        <Button label={t('editClient.save')} variant="filled" full busy={busy} disabled={!valid} onPress={() => { void save(); }} />
        {original.status !== 'archived' ? (
          <Button label={t('editClient.archive')} variant="plain" hue="red" full onPress={() => setConfirmArchive(true)} />
        ) : (
          <Button label={t('editClient.unarchive')} variant="gray" full onPress={() => { void setArchived(false); }} />
        )}
      </View>
      {owner ? (
        <Section footer={t('eraseClient.linkHint')}>
          <ListRow first icon="trash" hue="red" title={t('eraseClient.link')} onPress={() => router.push({ pathname: '/client/erase', params: { id } })} />
        </Section>
      ) : null}
      <Spacer />

      <ActionSheet
        visible={confirmArchive}
        title={t('editClient.archiveTitle', { name: original.fullName })}
        message={t('editClient.archiveBody')}
        onClose={() => setConfirmArchive(false)}
        actions={[{ label: t('editClient.archive'), icon: 'archive', destructive: true, onPress: () => { void setArchived(true); } }]}
      />
    </Body>
  );
}
