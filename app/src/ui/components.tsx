/**
 * The component library.
 *
 * Built to read as iOS 27 on an iPhone and to carry the same feel to the web
 * and Android builds: large titles over grouped content, inset rounded list
 * groups, capsule buttons, glass only where something floats.
 *
 * Two rules hold the look together. Anything tappable is a capsule, a circle,
 * or a full list row with a chevron; anything that merely contains is a
 * rounded rectangle. And the tint is spent on the action the trainer came to
 * take — most controls are grey.
 */

import React, { useRef, useState } from 'react';
import {
  ActivityIndicator, Animated, Platform, Pressable, RefreshControl, StyleSheet,
  Switch, Text, TextInput, useWindowDimensions, View,
  type KeyboardTypeOptions, type ScrollView, type StyleProp, type TextStyle, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';

import { useT } from '@/i18n';
import { activeLanguage, rightToLeft } from '@/i18n/active';
import { Glass } from './glass';
import { Icon, type IconName } from './icon';
import {
  inputEnd, inputStart, makeStyles, MAX_TEXT_SCALE, radius, space, TAB_BAR_CLEARANCE, textEnd, TOUCH, TOUCH_FLOOR, type as typography,
  useTheme, wash, type Hue, type Palette, type TypeStyle,
} from './theme';

/* ───────────────────────────── feedback ───────────────────────────── */

/** A light tap of haptic feedback. Silent where the platform has none. */
export function tap(kind: 'light' | 'medium' | 'success' | 'warning' | 'select' = 'light') {
  if (Platform.OS === 'web') return;
  if (kind === 'success') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  else if (kind === 'warning') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  else if (kind === 'select') void Haptics.selectionAsync();
  else void Haptics.impactAsync(kind === 'medium' ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light);
}

/* ─────────────────────────────── text ─────────────────────────────── */

export type Tone = 'label' | 'label2' | 'label3' | 'onTint' | Hue;

export function toneColor(c: Palette, tone: Tone): string {
  return (c as unknown as Record<string, string>)[tone] ?? c.label;
}

/** The colour to write in: a hue's readable shade, where `toneColor` is the hue itself. */
export function textColor(c: Palette, tone: Tone): string {
  return (c.ink as Record<string, string>)[tone] ?? toneColor(c, tone);
}

/**
 * Text in one of the Dynamic Type styles.
 *
 * Colour is named by role (`label2` for secondary) or by hue, so a screen
 * never hard-codes a value that is wrong in the other appearance.
 */
export function T({
  children, variant = 'body', tone = 'label', weight, align, lines, style, selectable, heading, fit,
}: {
  children: React.ReactNode;
  variant?: TypeStyle;
  tone?: Tone;
  weight?: TextStyle['fontWeight'];
  align?: TextStyle['textAlign'];
  lines?: number;
  style?: StyleProp<TextStyle>;
  selectable?: boolean;
  /** A title a screen reader can jump to. */
  heading?: boolean;
  /** One line that shrinks to its space when large text would cut the word off. */
  fit?: boolean;
}) {
  const { c } = useTheme();
  const { isRTL } = useT();
  return (
    <Text
      numberOfLines={fit ? 1 : lines}
      adjustsFontSizeToFit={fit}
      minimumFontScale={fit ? 0.75 : undefined}
      selectable={selectable}
      maxFontSizeMultiplier={MAX_TEXT_SCALE}
      accessibilityRole={heading ? 'header' : undefined}
      style={[
        typography[variant],
        { color: textColor(c, tone) },
        isRTL ? arabicText : null,
        weight ? { fontWeight: weight } : null,
        align ? { textAlign: align } : null,
        style,
        isRTL ? joinedLetters : null,
      ]}
    >
      {isRTL ? arabicOrder(children) : children}
    </Text>
  );
}

/**
 * A browser gives an empty field no direction, and sets the full stop of an
 * Arabic placeholder at the wrong end. Once something is typed, that decides.
 */
export function emptyDirection(value: string): { dir?: 'rtl' } {
  return Platform.OS === 'web' && value === '' && activeLanguage().locale === 'ar' ? { dir: 'rtl' } : {};
}

/** Words in a line, or a line in pieces, in the order an Arabic sentence runs. */
function arabicOrder(children: React.ReactNode): React.ReactNode {
  if (typeof children === 'string') return rightToLeft(children);
  if (!Array.isArray(children)) return children;
  const pieces = children.filter((x) => x !== null && x !== undefined && typeof x !== 'boolean');
  if (!pieces.every((x) => typeof x === 'string' || typeof x === 'number')) return children;
  return rightToLeft(pieces.join(''));
}

/**
 * Arabic letters join, and spacing between them pulls the joins apart, so the
 * tracking Apple sets for Latin does not apply.
 */
export const joinedLetters: TextStyle = { letterSpacing: 0 };

/**
 * Text with no alignment takes its side from its own first letter or from the
 * phone's language, so a Latin name would sit at the wrong edge of an Arabic
 * list. On a phone "left" is the start of the line, because React Native turns
 * it round; a browser takes it at its word.
 */
const arabicText: TextStyle = { textAlign: Platform.OS === 'web' ? 'right' : 'left' };

/**
 * A screen reader on a phone reads a grouped view in one go. A browser reads
 * the text as it comes, and would make a grouped view a stop on the way
 * through the page with the Tab key.
 */
const READ_AS_ONE = Platform.OS !== 'web';

/* ────────────────────────────── layout ────────────────────────────── */

export function HStack({
  children, gap = space.sm, align = 'center', justify, style, wrap,
}: {
  children: React.ReactNode;
  gap?: number;
  align?: ViewStyle['alignItems'];
  justify?: ViewStyle['justifyContent'];
  style?: StyleProp<ViewStyle>;
  wrap?: boolean;
}) {
  return (
    <View style={[{ flexDirection: 'row', alignItems: align, justifyContent: justify, gap }, wrap && { flexWrap: 'wrap' }, style]}>
      {children}
    </View>
  );
}

export function VStack({
  children, gap = space.sm, align, style,
}: { children: React.ReactNode; gap?: number; align?: ViewStyle['alignItems']; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ gap, alignItems: align }, style]}>{children}</View>;
}

export function Spacer({ size = space.md, flex }: { size?: number; flex?: boolean }) {
  return <View style={flex ? { flex: 1 } : { height: size, width: size }} />;
}

/**
 * A screen with an iOS large title.
 *
 * The big title scrolls away with the content, and a compact title on a glass
 * bar fades in as it goes — the same choreography as a native navigation bar,
 * done in JavaScript so the web build gets it too.
 */
export function Page({
  title, eyebrow, trailing, children, refreshing, onRefresh, tabBar = true, scrollRef,
  contentStyle, keyboard,
}: {
  title: string;
  /** A small line above the title: today's date, a count. */
  eyebrow?: string;
  /** Header buttons, right-aligned beside the title. */
  trailing?: React.ReactNode;
  children: React.ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  /** Leaves room for the floating tab bar. False for pushed screens. */
  tabBar?: boolean;
  scrollRef?: React.RefObject<ScrollView | null>;
  contentStyle?: StyleProp<ViewStyle>;
  keyboard?: boolean;
}) {
  const { c } = useTheme();
  const s = usePageStyles();
  const insets = useSafeAreaInsets();
  const y = useRef(new Animated.Value(0)).current;

  const barOpacity = y.interpolate({ inputRange: [24, 56], outputRange: [0, 1], extrapolate: 'clamp' });
  const top = insets.top;

  return (
    <View style={s.root}>
      <Animated.ScrollView
        ref={scrollRef as React.RefObject<ScrollView>}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y } } }], { useNativeDriver: true })}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps={keyboard ? 'handled' : undefined}
        keyboardDismissMode="on-drag"
        contentContainerStyle={[
          { paddingTop: top + space.sm, paddingBottom: tabBar ? TAB_BAR_CLEARANCE + insets.bottom : space.xxl + insets.bottom },
          contentStyle,
        ]}
        refreshControl={onRefresh ? (
          <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={c.label2} progressViewOffset={top} />
        ) : undefined}
      >
        <View style={s.titleRow}>
          <View style={{ flex: 1 }}>
            {eyebrow ? <T variant="footnote" tone="label2" weight="600" lines={1} style={s.eyebrow}>{eyebrow.toUpperCase()}</T> : null}
            <T variant="largeTitle" fit heading>{title}</T>
          </View>
          {trailing ? <HStack gap={space.sm}>{trailing}</HStack> : null}
        </View>
        {children}
      </Animated.ScrollView>

      {/* The same title again, for the eye only. */}
      <Animated.View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[s.bar, { height: top + 44, opacity: barOpacity }]}>
        <Glass style={StyleSheet.absoluteFill} intensity={60} />
        <View style={[s.barInner, { paddingTop: top }]}>
          <T variant="headline" lines={1}>{title}</T>
        </View>
      </Animated.View>
    </View>
  );
}

const usePageStyles = makeStyles((c) => ({
  root: { flex: 1, backgroundColor: c.bg },
  titleRow: {
    flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between',
    paddingHorizontal: space.xl, paddingBottom: space.md, gap: space.md,
  },
  eyebrow: { marginBottom: 2, letterSpacing: 0.4 },
  bar: { position: 'absolute', top: 0, start: 0, end: 0 },
  barInner: { flex: 1, alignItems: 'center', justifyContent: 'center' },
}));

/**
 * A plain scrolling body for pushed screens, under a native header.
 */
export function Body({
  children, keyboard, contentStyle, refreshing, onRefresh,
}: {
  children: React.ReactNode;
  keyboard?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Animated.ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps={keyboard ? 'handled' : undefined}
      keyboardDismissMode="on-drag"
      contentContainerStyle={[{ paddingTop: space.lg, paddingBottom: space.xxl + insets.bottom }, contentStyle]}
      refreshControl={onRefresh ? (
        <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={c.label2} />
      ) : undefined}
    >
      {children}
    </Animated.ScrollView>
  );
}

/* ───────────────────────────── surfaces ───────────────────────────── */

export function Card({
  children, style, padded = true, onPress, accessibilityLabel,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  padded?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const s = useSurfaceStyles();
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={() => { tap(); onPress(); }}
        style={({ pressed }) => [s.card, padded && s.padded, pressed && s.pressed, style]}
      >
        {children}
      </Pressable>
    );
  }
  return <View accessible={READ_AS_ONE && !!accessibilityLabel} accessibilityLabel={accessibilityLabel} style={[s.card, padded && s.padded, style]}>{children}</View>;
}

const useSurfaceStyles = makeStyles((c) => ({
  card: {
    backgroundColor: c.surface,
    borderRadius: radius.lg,
    ...(c.scheme === 'light' ? {
      shadowColor: '#000', shadowOpacity: 0.04, shadowRadius: 12, shadowOffset: { width: 0, height: 2 },
    } : {}),
  },
  padded: { padding: space.lg },
  pressed: { opacity: 0.75, transform: [{ scale: 0.985 }] },
}));

/**
 * An inset grouped section — the iOS Settings shape.
 *
 * A bold header with an optional trailing action, rows in one rounded group,
 * and a footnote underneath for whatever needs explaining.
 */
export function Section({
  title, action, onAction, footer, children, style, plain,
}: {
  title?: string;
  action?: string;
  onAction?: () => void;
  footer?: string;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Content without the rounded group: cards, tiles, a chart. */
  plain?: boolean;
}) {
  const s = useSectionStyles();
  return (
    <View style={[s.section, style]}>
      {title ? (
        <HStack justify="space-between" style={s.header}>
          <T variant="title3" weight="700" heading style={{ flexShrink: 1 }}>{title}</T>
          {action && onAction ? (
            <Pressable accessibilityRole="button" style={s.action} onPress={() => { tap('select'); onAction(); }}>
              {({ pressed }) => (
                <T variant="subhead" tone="tint" style={{ opacity: pressed ? 0.5 : 1 }}>{action}</T>
              )}
            </Pressable>
          ) : null}
        </HStack>
      ) : null}
      {plain ? children : <View style={s.group}>{children}</View>}
      {footer ? <T variant="footnote" tone="label2" style={s.footer}>{footer}</T> : null}
    </View>
  );
}

const useSectionStyles = makeStyles((c) => ({
  section: { marginHorizontal: space.lg, marginTop: space.xl },
  header: { paddingHorizontal: space.xs, marginBottom: space.sm },
  // Tall enough for a thumb; the margins give the height back to the header.
  action: { minHeight: TOUCH, minWidth: TOUCH, marginVertical: -10, justifyContent: 'center', alignItems: 'flex-end' },
  group: { backgroundColor: c.surface, borderRadius: radius.lg, overflow: 'hidden' },
  footer: { paddingHorizontal: space.lg, marginTop: space.sm },
}));

/** A rounded coloured square holding a white glyph — the Settings icon tile. */
export function IconTile({ icon, hue = 'tint', size = 30 }: { icon: IconName; hue?: Hue; size?: number }) {
  const { c } = useTheme();
  return (
    <View style={{
      width: size, height: size, borderRadius: size * 0.27, backgroundColor: toneColor(c, hue),
      alignItems: 'center', justifyContent: 'center',
    }}>
      <Icon name={icon} size={size * 0.58} color="#FFFFFF" />
    </View>
  );
}

/** A coloured glyph on a soft wash of the same colour — quieter than a tile. */
export function IconBubble({ icon, hue = 'tint', size = 36 }: { icon: IconName; hue?: Hue; size?: number }) {
  const { c } = useTheme();
  const color = toneColor(c, hue);
  return (
    <View style={{
      width: size, height: size, borderRadius: size / 2, backgroundColor: wash(color, 0.16),
      alignItems: 'center', justifyContent: 'center',
    }}>
      <Icon name={icon} size={size * 0.5} color={color} />
    </View>
  );
}

/**
 * One row in a grouped list.
 *
 * Leading icon tile or avatar, a title with an optional subtitle, a trailing
 * value, and an accessory. Separators are drawn inset from the leading
 * element, as on iOS, so the rows read as one group.
 */
export function ListRow({
  title, subtitle, value, valueTone = 'label2', icon, hue, leading, trailing, action, accessory,
  onPress, first, destructive, titleTone, lines = 2, subtitleLines = 2, accessibilityLabel, accessibilityHint,
}: {
  title: string;
  subtitle?: string;
  value?: string;
  valueTone?: Tone;
  icon?: IconName;
  hue?: Hue;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  /**
   * A button of its own at the end of a row that is itself a button. It sits
   * beside the row and not in it: VoiceOver reads a button as one thing, and
   * never finds another inside.
   */
  action?: React.ReactNode;
  accessory?: 'chevron' | 'check' | 'none';
  onPress?: () => void;
  /** Suppresses the separator above — pass for the first row in a group. */
  first?: boolean;
  destructive?: boolean;
  titleTone?: Tone;
  lines?: number;
  subtitleLines?: number;
  /** Instead of the row's own words, which are read out in order without it. */
  accessibilityLabel?: string;
  /** What pressing it does, where the words alone do not say. */
  accessibilityHint?: string;
}) {
  const s = useRowStyles();
  const { c } = useTheme();
  const lead = leading ?? (icon ? <IconTile icon={icon} hue={hue} /> : null);
  const showChevron = accessory === 'chevron' || (accessory === undefined && !!onPress && !trailing && !action);

  const aside = action ? <View style={[s.aside, !first && s.separator]}>{action}</View> : null;
  const content = (pressed: boolean) => (
    <View style={[s.row, pressed && { backgroundColor: c.fill2 }]}>
      {lead ? <View style={s.lead}>{lead}</View> : null}
      <View style={[s.main, !first && s.separator, !first && { marginStart: 0 }]}>
        <View style={{ flex: 1, paddingVertical: 10 }}>
          <T variant="body" tone={destructive ? 'red' : titleTone ?? 'label'} lines={lines}>{title}</T>
          {subtitle ? <T variant="subhead" tone="label2" lines={subtitleLines}>{subtitle}</T> : null}
        </View>
        {value ? <T variant="body" tone={valueTone} lines={1} style={s.value}>{value}</T> : null}
        {trailing}
        {accessory === 'check' ? <Icon name="check" size={17} color={c.tint} /> : null}
        {showChevron ? <Icon name="chevronRight" size={14} color={c.label3} weight="bold" /> : null}
      </View>
    </View>
  );

  // A row that only says something is read in one go. One with a control in it
  // is left open, or the control could not be reached.
  if (!onPress) {
    return (
      <View accessible={READ_AS_ONE && !trailing && !action} accessibilityLabel={accessibilityLabel}>
        {action ? <View style={s.beside}><View style={{ flex: 1 }}>{content(false)}</View>{aside}</View> : content(false)}
      </View>
    );
  }
  const button = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={accessory === 'check' ? { selected: true } : undefined}
      style={action ? { flex: 1 } : undefined}
      onPress={() => { tap('select'); onPress(); }}
    >
      {({ pressed }) => content(pressed)}
    </Pressable>
  );
  return action ? <View style={s.beside}>{button}{aside}</View> : button;
}

const useRowStyles = makeStyles((c) => ({
  row: { flexDirection: 'row', alignItems: 'stretch', paddingStart: space.lg, minHeight: TOUCH + 4 },
  lead: { justifyContent: 'center', marginEnd: space.md },
  main: {
    flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm,
    paddingEnd: space.lg, minHeight: TOUCH + 4,
  },
  beside: { flexDirection: 'row' },
  aside: { justifyContent: 'center', paddingEnd: space.lg },
  separator: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.separator },
  value: { maxWidth: '55%', textAlign: textEnd },
}));

/** A row holding a switch. */
export function ToggleRow({
  title, subtitle, value, onChange, icon, hue, first,
}: {
  title: string; subtitle?: string; value: boolean; onChange: (v: boolean) => void;
  icon?: IconName; hue?: Hue; first?: boolean;
}) {
  const { c } = useTheme();
  return (
    <ListRow
      title={title}
      subtitle={subtitle}
      icon={icon}
      hue={hue}
      first={first}
      accessory="none"
      trailing={
        <Switch
          accessibilityLabel={title}
          accessibilityHint={subtitle}
          value={value}
          onValueChange={(v) => { tap('select'); onChange(v); }}
          trackColor={{ true: c.green, false: c.fill }}
          thumbColor="#FFFFFF"
          {...(Platform.OS === 'web' ? { activeThumbColor: '#FFFFFF' } as object : {})}
        />
      }
    />
  );
}

/* ───────────────────────────── controls ───────────────────────────── */

type ButtonVariant = 'filled' | 'tinted' | 'gray' | 'plain' | 'destructive' | 'glass';
type ButtonSize = 'large' | 'medium' | 'small';

/**
 * A capsule button.
 *
 * `filled` is the one primary action on a screen; `tinted` and `gray` are the
 * supporting ones; `glass` floats over content.
 */
export function Button({
  label, onPress, variant = 'gray', size = 'large', icon, disabled, busy, style, hue, full,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  disabled?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Overrides the tint for a filled or tinted button. */
  hue?: Hue;
  /** Stretches to the container's width. */
  full?: boolean;
}) {
  const { c } = useTheme();
  const inactive = disabled || busy;
  const accent = toneColor(c, hue ?? 'tint');

  const bg =
    variant === 'filled' ? c.solid[hue ?? 'tint'] :
    variant === 'tinted' ? wash(accent, 0.15) :
    variant === 'gray' ? c.fill2 :
    variant === 'destructive' ? wash(c.red, 0.14) : 'transparent';
  const fg =
    variant === 'filled' ? c.onTint :
    variant === 'destructive' ? c.ink.red :
    variant === 'gray' || variant === 'glass' ? c.label : c.ink[hue ?? 'tint'];

  const height = size === 'large' ? 52 : size === 'medium' ? 40 : 32;
  const text: TypeStyle = size === 'small' ? 'subhead' : 'headline';

  const inner = busy
    ? <ActivityIndicator color={fg} />
    : (
      <HStack gap={6} justify="center">
        {icon ? <Icon name={icon} size={size === 'small' ? 14 : 17} color={fg} /> : null}
        <T variant={text} style={{ color: fg, flexShrink: 1 }} align="center" lines={2}>{label}</T>
      </HStack>
    );

  const shape: ViewStyle = {
    minHeight: height, borderRadius: radius.pill, paddingVertical: 4, paddingHorizontal: size === 'small' ? 14 : 22,
    alignItems: 'center', justifyContent: 'center', alignSelf: full ? 'stretch' : undefined,
  };

  // The two smaller sizes keep their looks and still take a thumb: what can be
  // pressed is 44 points tall, and overhangs the capsule by the difference.
  const slack = Math.max(0, (TOUCH - height) / 2);
  return (
    <View style={[full && { alignSelf: 'stretch' }, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !!inactive, busy: !!busy }}
        disabled={inactive}
        onPress={() => { tap(variant === 'filled' ? 'medium' : 'light'); onPress(); }}
        style={({ pressed }) => ({
          paddingVertical: slack, marginVertical: -slack,
          opacity: inactive ? 0.4 : pressed ? 0.7 : 1, transform: [{ scale: pressed ? 0.97 : 1 }],
        })}
      >
        {variant === 'glass'
          ? <Glass interactive style={shape}>{inner}</Glass>
          : <View style={[shape, { backgroundColor: bg }]}>{inner}</View>}
      </Pressable>
    </View>
  );
}

/** A circular icon button — glass by default, for headers and floating controls. */
export function IconButton({
  icon, onPress, label, variant = 'glass', size = 40, hue, badge, disabled,
}: {
  icon: IconName;
  onPress: () => void;
  label: string;
  variant?: 'glass' | 'gray' | 'filled' | 'tinted';
  size?: number;
  hue?: Hue;
  badge?: number;
  disabled?: boolean;
}) {
  const { c } = useTheme();
  const accent = hue ? toneColor(c, hue) : c.tint;
  const fg = variant === 'filled' ? c.onTint : variant === 'tinted' ? accent : c.label;
  // As with a small Button: pressable to 44 points whatever it looks like.
  const slack = Math.max(0, (TOUCH - size) / 2);
  const shape: ViewStyle = { width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center' };
  const glyph = <Icon name={icon} size={size * 0.45} color={fg} />;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !!disabled }}
        disabled={disabled}
        onPress={() => { tap(); onPress(); }}
        style={({ pressed }) => ({
          padding: slack, margin: -slack,
          opacity: disabled ? 0.4 : pressed ? 0.7 : 1, transform: [{ scale: pressed ? 0.94 : 1 }],
        })}
      >
        {variant === 'glass'
          ? <Glass interactive style={shape}>{glyph}</Glass>
          : (
            <View style={[shape, {
              backgroundColor: variant === 'filled' ? c.solid[hue ?? 'tint'] : variant === 'tinted' ? wash(accent, 0.15) : c.fill2,
            }]}>{glyph}</View>
          )}
      </Pressable>
      {badge ? (
        <View pointerEvents="none" style={{
          position: 'absolute', top: -2, end: -2, minWidth: 18, minHeight: 18, borderRadius: 9,
          backgroundColor: c.solid.red, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4,
        }}>
          <Text allowFontScaling={false} style={{ color: '#FFF', fontSize: 11, fontWeight: '700' }}>{badge > 99 ? '99+' : badge}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** A small capsule label: a status, a count, a category. */
export function Tag({ label, hue = 'gray', icon, solid }: { label: string; hue?: Hue; icon?: IconName; solid?: boolean }) {
  const { c } = useTheme();
  const color = toneColor(c, hue);
  return (
    <View style={{
      flexDirection: 'row', alignItems: 'center', gap: 4,
      paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill,
      backgroundColor: solid ? c.solid[hue] : wash(color, 0.15),
    }}>
      {icon ? <Icon name={icon} size={11} color={solid ? '#FFF' : color} /> : null}
      <T variant="caption" weight="600" style={{ color: solid ? '#FFF' : c.ink[hue] }}>{label}</T>
    </View>
  );
}

const AVATAR_HUES: Hue[] = ['tint', 'indigo', 'purple', 'pink', 'orange', 'teal', 'green', 'cyan'];

/** Initials on a colour picked from the name, so a person keeps theirs. */
export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  const { c } = useTheme();
  // A zero-width non-joiner between them, or two Arabic letters run together
  // into a word (ل and ا become لا). Latin letters do not notice it.
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('\u200C') || '?';
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  const hue = AVATAR_HUES[Math.abs(hash) % AVATAR_HUES.length]!;
  return (
    // The name is always written beside it, so the letters are not read out;
    // and they are a picture of the name, which does not grow with the text.
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{
      width: size, height: size, borderRadius: size / 2, backgroundColor: wash(c[hue], c.scheme === 'dark' ? 0.3 : 0.18),
      alignItems: 'center', justifyContent: 'center',
    }}>
      <Text allowFontScaling={false} style={{ color: c.ink[hue], fontSize: size * 0.38, fontWeight: '700' }}>{initials}</Text>
    </View>
  );
}

/** The iOS segmented control. */
export function Segmented<V extends string>({
  options, value, onChange, style,
}: {
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (v: V) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const s = useSegStyles();
  // Five labels do not fit a phone in equal shares: they share by length, a
  // size smaller, rather than being cut to "Overv…".
  const crowded = options.length > 4;
  return (
    <View style={[s.track, style]} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => { if (!on) { tap('select'); onChange(o.value); } }}
            style={[s.seg, crowded && s.crowded]}
          >
            <View style={[s.face, crowded && { paddingHorizontal: 4 }, on && s.on]}>
              <T variant={crowded ? 'footnote' : 'subhead'} weight={on ? '600' : '500'} fit>{o.label}</T>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const useSegStyles = makeStyles((c) => ({
  track: { flexDirection: 'row', backgroundColor: c.fill2, borderRadius: radius.pill },
  // The thumb takes the whole height of the track; the pill sits inside it.
  seg: { flex: 1, minHeight: TOUCH, padding: 3 },
  face: { flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, paddingHorizontal: 6 },
  crowded: { flexGrow: 1, flexShrink: 1, flexBasis: 'auto', paddingHorizontal: 0 },
  on: {
    backgroundColor: c.scheme === 'dark' ? '#636366' : '#FFFFFF',
    shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 2,
  },
}));

/** Horizontally scrolling filter chips. */
export function ChipBar<V extends string>({
  options, value, onChange,
}: {
  options: readonly { value: V; label: string; count?: number }[];
  value: V;
  onChange: (v: V) => void;
}) {
  const { c } = useTheme();
  return (
    <Animated.ScrollView horizontal accessibilityRole="tablist" showsHorizontalScrollIndicator={false} style={{ marginVertical: -5 }}
      contentContainerStyle={{ paddingHorizontal: space.lg, gap: space.sm }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => { tap('select'); onChange(o.value); }}
            style={({ pressed }) => ({ minHeight: TOUCH, minWidth: TOUCH, justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}
          >
            <View style={{
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
              minHeight: 34, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: on ? c.label : c.surface,
            }}>
              <T variant="subhead" weight="600" style={{ color: on ? c.bg : c.label }}>{o.label}</T>
              {o.count !== undefined ? (
                <T variant="footnote" style={{ color: on ? c.bg : c.label2 }}>{o.count}</T>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </Animated.ScrollView>
  );
}

/* ────────────────────────────── inputs ────────────────────────────── */

/** A labelled text field. */
export function Field({
  label, value, onChangeText, placeholder, keyboardType, secure, autoCapitalize, hint,
  style, multiline, tall, onCard, autoFocus,
}: {
  label?: string;
  value: string;
  onChangeText: (t: string) => void;
  placeholder?: string;
  keyboardType?: KeyboardTypeOptions;
  secure?: boolean;
  autoCapitalize?: 'none' | 'words' | 'sentences';
  hint?: string;
  style?: StyleProp<ViewStyle>;
  multiline?: boolean;
  /** Room for a paragraph rather than a line or two. */
  tall?: boolean;
  /** Inside a card, where the field's own white would vanish into it. */
  onCard?: boolean;
  autoFocus?: boolean;
}) {
  const s = useFieldStyles();
  const { c } = useTheme();
  return (
    <View style={style}>
      {label ? <T variant="footnote" tone="label2" weight="500" style={s.label}>{label}</T> : null}
      <TextInput
        maxFontSizeMultiplier={MAX_TEXT_SCALE}
        accessibilityLabel={label ?? placeholder}
        style={[s.input, multiline && s.multiline, tall && { minHeight: 180 }, onCard && { backgroundColor: c.fill2 }]}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        {...emptyDirection(value)}
        placeholderTextColor={c.label2}
        keyboardType={keyboardType}
        secureTextEntry={secure}
        autoCapitalize={autoCapitalize ?? 'sentences'}
        autoCorrect={false}
        multiline={multiline}
        autoFocus={autoFocus}
      />
      {hint ? <T variant="footnote" tone="label2" style={s.hint}>{hint}</T> : null}
    </View>
  );
}

/** A field inside a grouped list: label on the left, input filling the row. */
export function FieldRow({
  label, value, onChangeText, placeholder, keyboardType, autoCapitalize, first, secure, figures, suffix, compact,
}: {
  label: string;
  value: string;
  onChangeText: (t: string) => void;
  placeholder?: string;
  keyboardType?: KeyboardTypeOptions;
  autoCapitalize?: 'none' | 'words' | 'sentences';
  first?: boolean;
  secure?: boolean;
  /**
   * A phone number, an IBAN: groups of figures that keep their order in
   * Arabic. Android already does this for a phone keypad; iOS and a browser
   * would set "+973 3300 0000" back to front.
   */
  figures?: boolean;
  suffix?: string;
  /** A label only as wide as its words: two fields side by side, or a long value. */
  compact?: boolean;
}) {
  const s = useRowStyles();
  const f = useFieldStyles();
  const { c } = useTheme();
  const { locale } = useT();
  return (
    <View style={s.row}>
      <View style={[s.main, !first && s.separator]}>
        {/* The label and the unit keep their width and the input gives way. A
            browser gives a text input a width of its own (about 20 letters),
            and without minWidth: 0 it held on to that, squeezing the label
            onto three lines and pushing the unit off the card. */}
        <T variant="body" style={[f.inlineLabel, compact && { minWidth: 0 }]}>{label}</T>
        <TextInput
          maxFontSizeMultiplier={MAX_TEXT_SCALE}
          accessibilityLabel={label}
          style={[f.inline, figures && { writingDirection: 'ltr', textAlign: locale === 'ar' ? 'left' : 'right' }]}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          {...emptyDirection(value)}
          placeholderTextColor={c.label2}
          keyboardType={keyboardType}
          autoCapitalize={autoCapitalize ?? 'sentences'}
          autoCorrect={false}
          secureTextEntry={secure}
        />
        {suffix ? <T variant="body" tone="label2" style={{ flexShrink: 0 }}>{suffix}</T> : null}
      </View>
    </View>
  );
}

/** A big numeric field for loads and reps, read at arm's length. */
export function NumberField({
  label, value, onChangeText, placeholder, style, unit,
}: {
  label: string;
  value: string;
  onChangeText: (t: string) => void;
  placeholder?: string;
  style?: StyleProp<ViewStyle>;
  unit?: string;
}) {
  const s = useFieldStyles();
  const { c } = useTheme();
  return (
    <View style={[{ flex: 1 }, style]}>
      <T variant="caption2" tone="label2" align="center" style={{ marginBottom: 4, letterSpacing: 0.5 }}>
        {(unit ? `${label} · ${unit}` : label).toUpperCase()}
      </T>
      <TextInput
        maxFontSizeMultiplier={MAX_TEXT_SCALE}
        accessibilityLabel={label}
        style={s.number}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={c.label2}
        keyboardType="decimal-pad"
        selectTextOnFocus
      />
    </View>
  );
}

/** A search field in the iOS shape. */
export function SearchField({
  value, onChangeText, placeholder, style,
}: { value: string; onChangeText: (t: string) => void; placeholder?: string; style?: StyleProp<ViewStyle> }) {
  const { c } = useTheme();
  const { t } = useT();
  const s = useFieldStyles();
  const hint = placeholder ?? t('common.search');
  return (
    <View style={[s.search, style]}>
      <Icon name="search" size={16} color={c.label2} />
      <TextInput
        maxFontSizeMultiplier={MAX_TEXT_SCALE}
        accessibilityLabel={hint}
        style={s.searchInput}
        value={value}
        onChangeText={onChangeText}
        placeholder={hint}
        placeholderTextColor={c.label2}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        clearButtonMode="while-editing"
      />
      {value && Platform.OS !== 'ios' ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('common.clearSearch')} onPress={() => onChangeText('')} style={s.clear}>
          <Icon name="closeCircle" size={16} color={c.label3} />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * A stepper: a figure between minus and plus.
 *
 * Mid-set, a trainer nudges a load by a plate rather than typing it, so these
 * are big and the step is the smallest real increment.
 */
export function Stepper({
  label, value, onChange, step = 1, min = 0, format, unit, floor,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  format?: (v: number) => string;
  unit?: string;
  /** On the gym floor, mid-set: the buttons take a thumb 56 points wide. */
  floor?: boolean;
}) {
  const { c } = useTheme();
  const { t } = useT();
  const s = useStepperStyles();
  const reach = floor ? { padding: (TOUCH_FLOOR - TOUCH) / 2, margin: -(TOUCH_FLOOR - TOUCH) / 2 } : null;
  const text = format ? format(value) : String(value);
  // Two of these share a phone's width, and "102.5" at full size does not fit
  // between the buttons: it was cut to "10", which is another weight. Shrunk
  // to the room there is instead, a digit being about 0.62 of its size wide.
  const [room, setRoom] = useState(0);
  const { fontScale } = useWindowDimensions();
  const full = typography.metric.fontSize ?? 34;
  const size = room > 0 ? Math.min(full, Math.floor(room / (0.62 * Math.min(MAX_TEXT_SCALE, fontScale) * Math.max(1, text.length)))) : full;
  const set = (v: number) => { tap('select'); onChange(Math.max(min, Math.round(v * 1000) / 1000)); };
  return (
    <View style={s.wrap}>
      <T variant="caption2" tone="label2" align="center" style={{ letterSpacing: 0.5 }}>
        {(unit ? `${label} · ${unit}` : label).toUpperCase()}
      </T>
      <HStack gap={0} justify="space-between" style={{ marginTop: 6 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('common.decrease', { label })} onPress={() => set(value - step)} style={({ pressed }) => [reach, pressed && { opacity: 0.6 }]}>
          <View style={s.btn}><Icon name="minus" size={18} color={c.label} /></View>
        </Pressable>
        {/* Said as it changes: the thumb is on the button, not on the figure. */}
        <View style={{ flex: 1 }} accessibilityLiveRegion="polite" onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
          <T variant="metric" align="center" style={{ fontSize: size }} lines={1}>{text}</T>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t('common.increase', { label })} onPress={() => set(value + step)} style={({ pressed }) => [reach, pressed && { opacity: 0.6 }]}>
          <View style={s.btn}><Icon name="plus" size={18} color={c.label} /></View>
        </Pressable>
      </HStack>
    </View>
  );
}

const useStepperStyles = makeStyles((c) => ({
  wrap: { flex: 1, backgroundColor: c.surface2, borderRadius: radius.lg, padding: space.md },
  btn: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2, backgroundColor: c.fill2, alignItems: 'center', justifyContent: 'center' },
}));

const useFieldStyles = makeStyles((c) => ({
  label: { marginBottom: 6, marginStart: 4 },
  hint: { marginTop: 6, marginStart: 4 },
  input: {
    minHeight: 50, borderRadius: radius.md, backgroundColor: c.surface,
    color: c.label, paddingHorizontal: space.lg, ...typography.body, textAlign: inputStart,
  },
  multiline: { minHeight: 100, paddingTop: 14, textAlignVertical: 'top' },
  inlineLabel: { minWidth: 110, maxWidth: '60%', flexShrink: 0 },
  inline: { flex: 1, minWidth: 0, color: c.label, ...typography.body, minHeight: TOUCH, textAlign: inputEnd },
  number: {
    minHeight: TOUCH_FLOOR + 8, borderRadius: radius.md, backgroundColor: c.surface2,
    color: c.label, textAlign: 'center', ...typography.metric,
  },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: TOUCH,
    borderRadius: radius.pill, backgroundColor: c.fill2, paddingHorizontal: 12,
  },
  searchInput: { flex: 1, color: c.label, ...typography.body, minHeight: TOUCH, padding: 0 },
  clear: { width: TOUCH, minHeight: TOUCH, marginEnd: -12, alignItems: 'center', justifyContent: 'center' },
}));

/* ───────────────────────────── feedback ───────────────────────────── */

/** Shown where a list is legitimately empty, rather than a blank screen. */
export function EmptyState({
  icon = 'sparkles', title, message, action, onAction, hue = 'tint',
}: {
  icon?: IconName;
  title: string;
  message?: string;
  action?: string;
  onAction?: () => void;
  hue?: Hue;
}) {
  return (
    <VStack align="center" gap={space.sm} style={{ paddingVertical: space.xxl, paddingHorizontal: space.xl }}>
      <IconBubble icon={icon} hue={hue} size={56} />
      <Spacer size={space.xs} />
      <T variant="headline" align="center" heading>{title}</T>
      {message ? <T variant="subhead" tone="label2" align="center">{message}</T> : null}
      {action && onAction ? (
        <>
          <Spacer size={space.xs} />
          <Button label={action} onPress={onAction} variant="tinted" size="medium" />
        </>
      ) : null}
    </VStack>
  );
}

/** Something the trainer needs told, in place rather than in an alert. */
export function Banner({
  message, title, tone = 'orange', icon, action, onAction, style,
}: {
  message: string;
  title?: string;
  tone?: Hue;
  icon?: IconName;
  action?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { c } = useTheme();
  const color = toneColor(c, tone);
  return (
    <View style={[{
      flexDirection: 'row', gap: space.md, padding: space.lg, borderRadius: radius.lg,
      backgroundColor: wash(color, c.scheme === 'dark' ? 0.18 : 0.12),
    }, style]}>
      <Icon name={icon ?? (tone === 'red' ? 'warning' : tone === 'green' ? 'checkCircle' : 'info')} size={20} color={color} />
      <View style={{ flex: 1, gap: 2 }}>
        {title ? <T variant="headline">{title}</T> : null}
        <T variant="subhead" tone={title ? 'label2' : 'label'}>{message}</T>
        {action && onAction ? (
          <Pressable accessibilityRole="button" onPress={() => { tap('select'); onAction(); }}
            style={({ pressed }) => ({ minHeight: TOUCH, marginBottom: -space.md, justifyContent: 'center', alignSelf: 'flex-start', opacity: pressed ? 0.5 : 1 })}>
            <T variant="subhead" weight="600" tone={tone}>{action}</T>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** A thin track showing how far through something is. */
export function ProgressBar({ value, hue = 'tint', height = 6 }: { value: number; hue?: Hue; height?: number }) {
  const { c } = useTheme();
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(v * 100) }}
      style={{ height, borderRadius: height, backgroundColor: c.fill2, overflow: 'hidden' }}
    >
      <View style={{ width: `${v * 100}%`, height: '100%', borderRadius: height, backgroundColor: toneColor(c, hue) }} />
    </View>
  );
}

/** A hairline, inset like a list separator. */
export function Divider({ inset = space.lg }: { inset?: number }) {
  const { c } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.separator, marginStart: inset }} />;
}

/**
 * A figure with its label — one cell of a dashboard row.
 */
export function Stat({
  label, value, unit, icon, hue = 'tint', delta, deltaGood = true, onPress, style, footnote,
}: {
  label: string;
  value: string;
  unit?: string;
  icon?: IconName;
  hue?: Hue;
  /** e.g. "+12%" — coloured green or red by `deltaGood`. */
  delta?: string;
  deltaGood?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  footnote?: string;
}) {
  const { c } = useTheme();
  return (
    <Card onPress={onPress} style={[{ flex: 1, minWidth: 140 }, style]} accessibilityLabel={[`${label}: ${value}${unit ? ` ${unit}` : ''}`, delta, footnote].filter(Boolean).join('. ')}>
      <HStack gap={6}>
        {icon ? <Icon name={icon} size={14} color={toneColor(c, hue)} /> : null}
        <T variant="footnote" weight="600" tone={hue} lines={2} style={{ flexShrink: 1 }}>{label}</T>
      </HStack>
      <Spacer size={6} />
      <HStack gap={4} align="baseline">
        <T variant="metricSmall" lines={1}>{value}</T>
        {unit ? <T variant="footnote" tone="label2">{unit}</T> : null}
      </HStack>
      {delta || footnote ? (
        <HStack gap={6} style={{ marginTop: 2 }}>
          {delta ? <T variant="footnote" weight="600" tone={deltaGood ? 'green' : 'red'}>{delta}</T> : null}
          {footnote ? <T variant="footnote" tone="label2" lines={1}>{footnote}</T> : null}
        </HStack>
      ) : null}
    </Card>
  );
}

/** Wraps a set of Stats into rows of two. */
export function StatGrid({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md, marginHorizontal: space.lg }}>{children}</View>;
}
