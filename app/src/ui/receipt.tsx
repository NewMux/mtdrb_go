/** Taking a receipt's photograph and sending it to be kept, for the two expense screens. */

import React, { useCallback, useState } from 'react';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import { ImageError } from '@/features/media';
import { uploadReceipt } from '@/features/receipts';
import { useT } from '@/i18n';
import { pickImage } from '@/lib/pick-image';
import { DEMO, useApp } from '@/state/app';
import { ActionSheet } from './sheet';

export function useReceiptUpload(onStored: (mediaId: string) => void | Promise<void>) {
  const { api } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const take = useCallback(async (from: 'camera' | 'library') => {
    setProblem(null);
    if (DEMO) { setProblem(t('expenses.demoReceipt')); return; }
    try {
      const image = await pickImage(from);
      if (image === null) return;
      if (image === 'denied') { setProblem(t('expenses.cameraDenied')); return; }
      setUploading(true);
      await onStored(await uploadReceipt(api, image));
    } catch (cause) {
      setProblem(
        cause instanceof NetworkError ? t('expenses.receiptOffline')
          : cause instanceof ImageError
            ? t(cause.problem === 'type' ? 'expenses.receiptType' : cause.problem === 'size' ? 'expenses.receiptSize' : 'expenses.receiptFailed')
            : describeError(cause, i18n),
      );
    } finally {
      setUploading(false);
    }
  }, [api, i18n, onStored, t]);

  return { take, uploading, problem };
}

export function ReceiptSheet({ visible, onClose, take }: {
  visible: boolean; onClose: () => void; take: (from: 'camera' | 'library') => Promise<void>;
}) {
  const { t } = useT();
  return (
    <ActionSheet
      visible={visible}
      title={t('expenses.addReceipt')}
      onClose={onClose}
      actions={[
        { label: t('expenses.takePhoto'), icon: 'photo', onPress: () => { void take('camera'); } },
        { label: t('expenses.choosePhoto'), icon: 'layers', onPress: () => { void take('library'); } },
      ]}
    />
  );
}
