/** What the practice does about missed sessions, empty packages and late cancellations. */

import React, { useState } from 'react';

import type { SettingsPatch } from '@/api/account';
import type { PracticeProfile } from '@/features/settings';
import { useT } from '@/i18n';
import { Button, Field, Section, Spacer, Stepper, ToggleRow } from '@/ui/components';
import { PracticePage, SaveBar, useSaveSettings } from '@/ui/settings';
import { space } from '@/ui/theme';

export default function PoliciesScreen() {
  return <PracticePage>{(start, _, canEdit) => <PoliciesForm start={start} canEdit={canEdit} />}</PracticePage>;
}

/** The server's limit on the policy's length. */
const MAX_POLICY = 2000;

function PoliciesForm({ start, canEdit }: { start: PracticeProfile; canEdit: boolean }) {
  const { t, number } = useT();
  const form = useSaveSettings();
  const [threshold, setThreshold] = useState(start.lowBalanceThreshold);
  const [inactive, setInactive] = useState(start.inactiveAfterDays);
  const [overdraft, setOverdraft] = useState(start.allowOverdraft);
  const [noShow, setNoShow] = useState(start.noShowIsBillable);
  const [policy, setPolicy] = useState(start.cancellationPolicy);

  // Only what changed, so two devices changing different things (one of them
  // offline) do not undo each other.
  const patch: SettingsPatch = {};
  if (threshold !== start.lowBalanceThreshold) patch.low_balance_threshold = threshold;
  if (inactive !== start.inactiveAfterDays) patch.automations = { inactive_after_days: inactive };
  if (overdraft !== start.allowOverdraft) patch.allow_overdraft = overdraft;
  if (noShow !== start.noShowIsBillable) patch.no_show_is_billable = noShow;
  if (policy.trim() !== start.cancellationPolicy) patch.cancellation_policy = policy.trim();

  return (
    <>
      <Section title={t('business.renewal')} footer={t('business.lowBalanceHint')} plain>
        <Stepper label={t('business.lowBalance')} value={threshold} onChange={(v) => setThreshold(Math.min(v, 100))} format={(v) => number(v)} />
      </Section>

      <Section footer={t('business.inactiveAfterHint')} plain>
        <Stepper label={t('business.inactiveAfter')} value={inactive} min={1} onChange={(v) => setInactive(Math.min(v, 365))}
          format={(v) => t('counts.days', { count: v })} />
      </Section>

      <Section title={t('business.credits')}>
        <ToggleRow first title={t('business.noShow')} subtitle={t('business.noShowHint')} value={noShow} onChange={setNoShow} />
        <ToggleRow title={t('business.overdraft')} subtitle={t('business.overdraftHint')} value={overdraft} onChange={setOverdraft} />
      </Section>

      <Section title={t('business.cancellation')} footer={t('business.cancellationHint')} plain>
        <Field value={policy} onChangeText={(v) => setPolicy(v.slice(0, MAX_POLICY))} multiline tall placeholder={t('business.cancellationPlaceholder')} />
        {policy.trim() === '' && canEdit ? (
          <>
            <Spacer size={space.sm} />
            <Button label={t('business.cancellationExample')} variant="gray" size="medium" onPress={() => setPolicy(t('business.cancellationExampleText'))} />
          </>
        ) : null}
      </Section>

      <SaveBar form={form} hidden={!canEdit} disabled={Object.keys(patch).length === 0} onSave={() => { void form.save(patch); }} />
    </>
  );
}
