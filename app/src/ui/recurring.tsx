/** A repeating invoice as one row: what, how often, and when the next is due. */

import React from 'react';
import { useRouter } from 'expo-router';

import type { RecurringInvoice } from '@/features/recurring';
import { useT, type I18n } from '@/i18n';
import { localDay } from '@/lib/day';
import { AmountTag } from './business';
import { Avatar, ListRow, Tag } from './components';
import { money } from './format';

export const frequency = ({ t }: Pick<I18n, 't'>, r: Pick<RecurringInvoice, 'cadence' | 'every'>): string =>
  t(r.cadence === 'weekly' ? 'recurring.weekly' : 'recurring.monthly', { count: r.every });

/** `named` is off where the screen is already about one client. */
export function RecurringRow({ item, first, named = true }: { item: RecurringInvoice; first?: boolean; named?: boolean }) {
  const i18n = useT();
  const { t, date } = i18n;
  const router = useRouter();
  const what = item.lines.map((l) => l.description).join(' + ');
  const when = item.paused ? null
    : item.nextRunOn === null ? t('recurring.ended')
    // Due today or before: the server makes it when it next hears from here.
    : item.nextRunOn <= localDay() ? t('recurring.due')
    : t('recurring.next', { date: date(item.nextRunOn, 'short') });
  return (
    <ListRow
      first={first}
      leading={named ? <Avatar name={item.clientName} size={36} /> : undefined}
      icon={named ? undefined : 'repeat'}
      hue={item.paused || item.nextRunOn === null ? 'gray' : 'indigo'}
      title={named ? item.clientName : what}
      subtitle={[frequency(i18n, item), when, named ? what : null].filter(Boolean).join(' · ')}
      trailing={(
        <AmountTag amount={money(item.totalMinor, item.currency)}
          tag={item.paused ? <Tag label={t('recurring.paused')} hue={item.problem ? 'orange' : 'gray'} />
            : item.problem === 'left_as_draft' ? <Tag label={t('invoices.status.draft')} hue="orange" />
            : item.problem ? <Tag label={t('recurring.missed')} hue="orange" />
            : item.autoIssue ? <Tag label={t('recurring.autoTag')} hue="green" /> : null} />
      )}
      onPress={() => router.push({ pathname: '/recurring/edit', params: { id: item.id } })}
    />
  );
}
