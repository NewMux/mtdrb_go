/** The frame the signed-out pages share: centred, narrow, clear of the keyboard. */

import React from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Banner, IconTile, Spacer, T } from './components';
import type { IconName } from './icon';
import { space, useTheme } from './theme';

export function AuthPage({ icon, title, intro, error, children }: {
  icon: IconName;
  title: string;
  intro: string;
  error?: string | null;
  children: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={{
          padding: space.xl, paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.xl,
          flexGrow: 1, justifyContent: 'center', width: '100%', maxWidth: 460, alignSelf: 'center',
        }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ alignItems: 'center', marginBottom: space.xl }}>
          <IconTile icon={icon} hue="tint" size={72} />
          <Spacer size={space.lg} />
          <T variant="largeTitle" align="center">{title}</T>
          <T variant="body" tone="label2" align="center" style={{ marginTop: 6 }}>{intro}</T>
        </View>
        {error ? <Banner message={error} tone="red" style={{ marginBottom: space.lg }} /> : null}
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
