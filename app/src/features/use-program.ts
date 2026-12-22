/**
 * A programme being edited, saved as it changes.
 *
 * There is no Save button in the builder — edits land on the device a moment
 * after they are made, the way Notes works, and pending changes are flushed
 * when the screen goes away so the screen underneath reloads the latest.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';

import { useApp } from '@/state/app';
import { useAttempt, useReadFailure } from '@/state/notice';
import { getProgram, saveProgram, type ProgramDoc } from './programs';

const DELAY_MS = 500;

export function useProgram(id: string | undefined) {
  const { db, touch } = useApp();
  const [doc, setDoc] = useState<ProgramDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const attempt = useAttempt();
  const pending = useRef<ProgramDoc | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const next = pending.current;
    pending.current = null;
    if (next && db) {
      try {
        await saveProgram(db, next);
      } catch (cause) {
        // Kept for the next try, unless something newer is already waiting.
        pending.current ??= next;
        throw cause;
      }
      touch();
    }
  }, [db, touch]);
  /** A save nobody pressed a button for: a failure is said, and nothing waits on it. */
  const settle = useCallback(() => { void attempt(flush); }, [attempt, flush]);

  const load = useCallback(async () => {
    if (!db || !id) return;
    setLoading(true);
    try {
      setDoc(await getProgram(db, id));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error(String(cause)));
    } finally {
      setLoading(false);
    }
  }, [db, id]);
  useReadFailure(useId(), error, load);

  // Reload on focus, so returning from the day editor shows its edits —
  // unless this screen has its own edits still waiting to save.
  useFocusEffect(useCallback(() => {
    if (!pending.current) void load();
    return () => settle();
  }, [load, settle]));

  useEffect(() => () => settle(), [settle]);

  const update = useCallback((change: (d: ProgramDoc) => ProgramDoc) => {
    setDoc((current) => {
      if (!current) return current;
      const next = change(current);
      pending.current = next;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(settle, DELAY_MS);
      return next;
    });
  }, [settle]);

  // A programme that could not be read is not one that is missing.
  return { doc, loading: loading || (error !== null && doc === null), update, flush, reload: load };
}
