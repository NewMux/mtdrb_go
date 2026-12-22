import React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';

import { useT } from '@/i18n';
import { EmptyState } from '@/ui/components';
import { useTheme } from '@/ui/theme';

export default function NotFound() {
  const router = useRouter();
  const { c } = useTheme();
  const { t } = useT();
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, justifyContent: 'center' }}>
      <EmptyState
        icon="info"
        title={t('notFound.title')}
        message={t('notFound.body')}
        action={t('notFound.back')}
        onAction={() => router.replace('/')}
      />
    </View>
  );
}
