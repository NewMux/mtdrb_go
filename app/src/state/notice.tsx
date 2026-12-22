/**
 * What a screen has to say when something fails.
 *
 * Every screen has its own (ui/screen.tsx puts it there) rather than the app
 * having one, because a form opens as a sheet above the rest of the app, and
 * a message drawn underneath the sheet is a message nobody sees.
 *
 * Two kinds. A press that failed says why, once. A read that failed stays on
 * the screen with a way to try again, because a list that could not be read
 * otherwise looks exactly like a list with nothing in it.
 */

import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';

import { describeError } from '@/api/describe';
import { useT } from '@/i18n';
import { attempt, oneAtATime, withRead, type FailedReads } from '@/lib/attempt';

interface NoticeActions {
  say: (message: string) => void;
  clear: () => void;
  /** A read that failed, with how to run it again; null once it has worked. */
  read: (id: string, retry: (() => void) | null) => void;
}

interface NoticeState {
  message: string | null;
  reads: FailedReads;
}

// Outside a screen there is nowhere to say it. The log still has it.
const nowhere: NoticeActions = { say: () => undefined, clear: () => undefined, read: () => undefined };

const Actions = createContext<NoticeActions>(nowhere);
const State = createContext<NoticeState>({ message: null, reads: new Map() });

export function NoticeProvider({ children }: { children: React.ReactNode }) {
  const [message, setMessage] = useState<string | null>(null);
  const [reads, setReads] = useState<FailedReads>(() => new Map());
  // Never changes, so a screen that only reports does not redraw when it does.
  const actions = useMemo<NoticeActions>(() => ({
    say: setMessage,
    clear: () => setMessage(null),
    read: (id, retry) => setReads((was) => withRead(was, id, retry)),
  }), []);
  const state = useMemo(() => ({ message, reads }), [message, reads]);
  return (
    <Actions.Provider value={actions}>
      <State.Provider value={state}>{children}</State.Provider>
    </Actions.Provider>
  );
}

export const useNoticeActions = () => useContext(Actions);
export const useNotice = () => useContext(State);

/**
 * Runs something a press asked for, and says why if it fails. Answers whether
 * it worked, so a screen can go back only then.
 *
 * It does not hold anything up while it runs: in the logger a set ticked off
 * while the last one is still being written must not be dropped. A button that
 * should ignore a second tap uses `useAction`.
 */
export function useAttempt(): (work: () => unknown) => Promise<boolean> {
  const actions = useNoticeActions();
  const i18n = useT();
  return useCallback((work) => attempt(work, {
    clear: actions.clear,
    fail: (cause) => {
      // The sentence on screen is for the trainer; the log keeps the cause.
      console.warn('failed:', cause);
      actions.say(describeError(cause, i18n));
    },
  }), [actions, i18n]);
}

/** `useAttempt` for a button: busy while it runs, deaf to a second tap, free again whatever happens. */
export function useAction(): { busy: boolean; run: (work: () => unknown) => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const attempting = useAttempt();
  const gate = useRef<ReturnType<typeof oneAtATime> | null>(null);
  gate.current ??= oneAtATime(setBusy);
  const run = useCallback((work: () => unknown) => gate.current!(() => attempting(work)), [attempting]);
  return { busy, run };
}

/**
 * Reads something once into a form, where `useQuery` would keep overwriting
 * what is being typed. A read that fails says so with Try Again, because a
 * form waiting for it has nothing else to show. `gone` answers whether the
 * screen, or this attempt, has been left behind.
 */
export function useLoad(work: (gone: () => boolean) => Promise<unknown>, deps: React.DependencyList): void {
  const [error, setError] = useState<Error | null>(null);
  const [tries, setTries] = useState(0);
  const latest = useRef(work);
  latest.current = work;
  useEffect(() => {
    let left = false;
    latest.current(() => left).then(
      () => { if (!left) setError(null); },
      (cause: unknown) => { if (!left) setError(cause instanceof Error ? cause : new Error(String(cause))); },
    );
    return () => { left = true; };
    // The caller's list decides when it reads again, as with useQuery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tries, ...deps]);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  useReadFailure(useId(), error, retry);
}

/** Puts a failed read on the screen's notice while it is failing. */
export function useReadFailure(id: string, error: Error | null, retry: () => void): void {
  const { read } = useNoticeActions();
  useEffect(() => {
    if (!error) return;
    console.warn('could not read:', error);
    read(id, retry);
    return () => read(id, null);
  }, [read, id, error, retry]);
}
