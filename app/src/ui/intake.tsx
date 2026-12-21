/**
 * The pieces intake shares between the New Client wizard and the profile:
 * the PAR-Q form, the waiver with its signature pad, and the starting
 * measurements. Each is a controlled form; the screens decide when to save.
 *
 * The signature pad draws with react-native-svg and a PanResponder, so it
 * works the same on iOS, Android and the web, and needs no upload: the
 * strokes become SVG path data (features/intake.signaturePath) that travel
 * in the offline operation.
 */

import React, { useMemo, useRef, useState } from 'react';
import { PanResponder, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import {
  PARQ_QUESTIONS, parqComplete, parqNeedsClearance, signaturePath, type ParqAnswers, type Point,
} from '@/features/intake';
import { useT, type TKey } from '@/i18n';
import { Banner, Button, Card, Field, FieldRow, HStack, Section, Segmented, T, ToggleRow, VStack } from './components';
import { radius, space, TOUCH, useTheme } from './theme';

/* ───────────────────────────── PAR-Q ───────────────────────────── */

export function ParqForm({ answers, onChange, cleared, onCleared }: {
  answers: ParqAnswers;
  onChange: (answers: ParqAnswers) => void;
  /** Whether to record a doctor's clearance with the questionnaire. */
  cleared: boolean;
  onCleared: (cleared: boolean) => void;
}) {
  const { t } = useT();
  const { c } = useTheme();
  const flagged = parqNeedsClearance(answers);
  const complete = parqComplete(answers);
  const options = useMemo(() => [
    { value: 'no' as const, label: t('intake.parq.no') },
    { value: 'yes' as const, label: t('intake.parq.yes') },
  ], [t]);

  return (
    <>
      <Section plain footer={t('intake.parq.detailHint')}>
        <Card padded={false}>
          {PARQ_QUESTIONS.map((q, i) => {
            const value = answers[q];
            return (
              <View
                key={q}
                style={[{ padding: space.lg, gap: space.md }, i > 0 && { borderTopWidth: 0.5, borderTopColor: c.separator }]}
                accessibilityLabel={`${i + 1}. ${t(`intake.parq.questions.${q}` as TKey)}`}
              >
                <HStack gap={space.sm} align="flex-start">
                  <T variant="subhead" tone="label2" weight="700" style={{ minWidth: 18 }}>{i + 1}</T>
                  <T variant="body" style={{ flex: 1 }}>{t(`intake.parq.questions.${q}` as TKey)}</T>
                </HStack>
                <SegmentedAnswer
                  options={options}
                  value={value === undefined ? null : value ? 'yes' : 'no'}
                  onChange={(v) => onChange({ ...answers, [q]: v === 'yes' })}
                />
              </View>
            );
          })}
        </Card>
      </Section>
      {complete && flagged ? (
        <>
          <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="orange" icon="heartPulse" message={t('intake.parq.clearanceNeeded')} />
          <Section>
            <ToggleRow first title={t('intake.parq.clearedNow')} subtitle={t('intake.parq.clearedNowHint')} value={cleared} onChange={onCleared} icon="shield" hue="green" />
          </Section>
        </>
      ) : null}
      {complete && !flagged ? (
        <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="green" icon="checkCircle" message={t('intake.parq.allClear')} />
      ) : null}
      {!complete ? (
        <T variant="footnote" tone="label2" align="center" style={{ marginTop: space.md, paddingHorizontal: space.xl }}>{t('intake.parq.answerAll')}</T>
      ) : null}
    </>
  );
}

/** Yes/No with no answer chosen until the trainer picks one. */
function SegmentedAnswer({ options, value, onChange }: {
  options: { value: 'yes' | 'no'; label: string }[];
  value: 'yes' | 'no' | null;
  onChange: (v: 'yes' | 'no') => void;
}) {
  if (value !== null) return <Segmented options={options} value={value} onChange={onChange} />;
  return (
    <HStack gap={space.sm}>
      {options.map((o) => (
        <Button key={o.value} label={o.label} variant="gray" size="medium" style={{ flex: 1 }} onPress={() => onChange(o.value)} />
      ))}
    </HStack>
  );
}

/* ───────────────────────────── signature ───────────────────────────── */

/**
 * A finger-drawn signature. Strokes are kept in a ref while drawing (a state
 * update per touch move would re-render the whole form) and handed up when
 * each stroke ends.
 */
export function SignaturePad({ strokes, onChange, height = 160 }: {
  strokes: Point[][];
  onChange: (strokes: Point[][]) => void;
  height?: number;
}) {
  const { t } = useT();
  const { c } = useTheme();
  const live = useRef<Point[] | null>(null);
  const [, redraw] = useState(0);
  const [width, setWidth] = useState(0);
  const latest = useRef(strokes);
  latest.current = strokes;

  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    // A signature must not scroll the page out from under the finger.
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => {
      live.current = [{ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY }];
      redraw((n) => n + 1);
    },
    onPanResponderMove: (e) => {
      live.current?.push({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY });
      redraw((n) => n + 1);
    },
    onPanResponderRelease: () => {
      if (live.current && live.current.length > 0) onChange([...latest.current, live.current]);
      live.current = null;
    },
    onPanResponderTerminate: () => {
      if (live.current && live.current.length > 0) onChange([...latest.current, live.current]);
      live.current = null;
    },
  }), [onChange]);

  const drawn = signaturePath(live.current ? [...strokes, live.current] : strokes);

  return (
    <VStack gap={space.sm}>
      <View
        onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
        style={{
          height, borderRadius: radius.md, backgroundColor: c.surface,
          borderWidth: 1, borderColor: c.separator, overflow: 'hidden',
        }}
        accessible
        accessibilityLabel={t('intake.waiver.drawLabel')}
        {...responder.panHandlers}
      >
        {width > 0 ? (
          <Svg width={width} height={height} pointerEvents="none">
            {drawn ? <Path d={drawn} stroke={c.label} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" fill="none" /> : null}
          </Svg>
        ) : null}
        {!drawn ? (
          <View pointerEvents="none" style={{ position: 'absolute', left: space.lg, right: space.lg, bottom: space.lg, borderTopWidth: 1, borderTopColor: c.separator, paddingTop: 4 }}>
            <T variant="caption" tone="label3">{t('intake.waiver.draw')}</T>
          </View>
        ) : null}
      </View>
      <HStack justify="space-between">
        <T variant="footnote" tone="label2" style={{ flex: 1 }}>{t('intake.waiver.drawHint')}</T>
        <Button label={t('intake.waiver.clear')} variant="plain" size="small" disabled={strokes.length === 0} onPress={() => onChange([])} style={{ minHeight: TOUCH }} />
      </HStack>
    </VStack>
  );
}

/* ───────────────────────────── waiver ───────────────────────────── */

export interface WaiverDraft {
  /** Set when the practice already has a waiver; otherwise the trainer writes one. */
  waiverId: string | null;
  title: string;
  body: string;
  version: number | null;
  agreed: boolean;
  signedName: string;
  strokes: Point[][];
}

export function waiverReady(d: WaiverDraft): boolean {
  return d.agreed && d.signedName.trim() !== '' && d.title.trim() !== '' && d.body.trim() !== '';
}

export function WaiverForm({ draft, onChange }: { draft: WaiverDraft; onChange: (d: WaiverDraft) => void }) {
  const { t } = useT();
  const set = (patch: Partial<WaiverDraft>) => onChange({ ...draft, ...patch });
  return (
    <>
      {draft.waiverId ? (
        <Section plain>
          <Card>
            <T variant="headline">{draft.title}</T>
            {draft.version ? <T variant="caption" tone="label2" style={{ marginBottom: space.sm }}>{t('intake.waiver.version', { version: draft.version })}</T> : null}
            <T variant="body" selectable>{draft.body}</T>
          </Card>
        </Section>
      ) : (
        <>
          <Banner style={{ marginHorizontal: space.lg, marginTop: space.xl }} tone="tint" icon="note" message={t('intake.waiver.noneYet')} />
          <Section>
            <FieldRow first label={t('intake.waiver.docTitle')} value={draft.title} onChangeText={(title) => set({ title })} autoCapitalize="words" />
          </Section>
          <Section plain>
            <Field label={t('intake.waiver.docBody')} value={draft.body} onChangeText={(body) => set({ body })} multiline />
          </Section>
        </>
      )}
      <Section>
        <ToggleRow first title={t('intake.waiver.agree')} value={draft.agreed} onChange={(agreed) => set({ agreed })} icon="checkCircle" hue="green" />
        <FieldRow label={t('intake.waiver.signedName')} value={draft.signedName} onChangeText={(signedName) => set({ signedName })} autoCapitalize="words" placeholder={t('intake.contact.required')} />
      </Section>
      <Section plain>
        <SignaturePad strokes={draft.strokes} onChange={(strokes) => set({ strokes })} />
      </Section>
    </>
  );
}
