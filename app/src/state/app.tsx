/**
 * Everything the screens share: the database, the API client, who is signed
 * in, and the sync loop.
 *
 * One provider rather than several because these four are not independent —
 * the API client needs the token store, sync needs both the database and the
 * client, and signing out has to clear all of it together. Splitting them
 * would only invite a screen to hold a client for an account that is gone.
 */

import React, {
  createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState,
} from 'react';
import { AppState as RNAppState, type AppStateStatus } from 'react-native';
import Constants from 'expo-constants';
import { getLocales } from 'expo-localization';

import { describeError } from '@/api/describe';
import { ApiClient, NetworkError } from '@/api/client';
import type { Account, SessionResponse } from '@/api/types';
import { openDatabase } from '@/db';
import { getMeta, setMeta, type Database } from '@/db/types';
import { forgetWhenQuiet } from '@/db/forget';
import { adoptDevice, checkNewPractice, claimDevice } from '@/db/owner';
import { currentI18n, type Locale } from '@/i18n';
import { resolveLanguage, type LanguagePreference } from '@/i18n/language';
import { isRTL } from '@/i18n/plural';
import { needsRestart, restartInto } from '@/lib/direction';
import { deviceTimeZone } from '@/lib/locale';
import { clearSharedFiles } from '@/lib/share-file';
import { isWeb, secureTokens } from '@/auth/tokens';
import { synchronise, type SyncReport } from '@/sync/engine';
import { DEMO_ACCOUNT, seedDemo } from '@/demo/seed';
import { flushSetup, markSetupNeeded, pendingSetup } from '@/features/onboarding';
import { withPracticeCurrency } from '@/features/settings';
import { useReadFailure } from '@/state/notice';
import * as outbox from '@/sync/outbox';
import { photoCounts, sweepPhotoFiles, uploadPhotos } from '@/features/photos';
import { photoFiles } from '@/lib/photo-files';

/** How often a foregrounded app tries to drain the outbox. */
const SYNC_INTERVAL_MS = 45_000;

/**
 * A build with no server behind it.
 *
 * Not a mock: every screen already reads local SQLite, so this is the real app
 * with the sync engine idle. What it cannot do is anything the server decides
 * — burn a credit, recognise revenue, settle an invoice — so those stay
 * queued, exactly as they would on a phone with no signal.
 */
export const DEMO = process.env.EXPO_PUBLIC_DEMO === '1';

const ACCOUNT_KEY = 'auth.account';
const PREFS_KEY = 'ui.prefs';
/**
 * Set once someone has chosen "Explore with Sample Data" in a demo build. Not
 * under auth.* or sync.*: the demo practice is not a real one to forget.
 */
const DEMO_ENTERED_KEY = 'demo.entered';
/** The direction last restarted into, so a phone that refuses it is asked once, not for ever. */
const DIRECTION_KEY = 'ui.direction';

/**
 * Device-local preferences.
 *
 * Kept on the device rather than the server: a trainer who wants dark mode on
 * the gym tablet and light on their phone should get both.
 */
export interface Prefs {
  /** 'system' follows the phone's languages (src/i18n/language.ts). */
  language: LanguagePreference;
  theme: 'system' | 'light' | 'dark';
  units: 'kg' | 'lb';
  /** Default rest between working sets, in seconds. */
  restSeconds: number;
}

export const DEFAULT_PREFS: Prefs = { language: 'system', theme: 'system', units: 'kg', restSeconds: 90 };
const LAST_SYNC_KEY = 'sync.last_at';

/**
 * Read once: a phone whose language changes restarts the app itself on iOS,
 * and on Android the next launch picks it up, with the layout to match.
 */
const deviceLanguages: string[] = (() => {
  try {
    return getLocales().map((l) => l.languageTag);
  } catch {
    return [];
  }
})();

export interface SyncState {
  running: boolean;
  offline: boolean;
  lastSyncAt: string | null;
  pending: number;
  failed: number;
  error: string | null;
}

interface AppContextValue {
  /** Null only before the database has opened. */
  db: Database | null;
  /**
   * Set when the local database could not be opened at all.
   *
   * Worth its own state rather than a thrown error: without a database there
   * is no app, and the honest thing is to say so. Leaving `ready` false
   * instead left the launch spinner turning for ever, which looks identical
   * to a slow network and tells the trainer nothing.
   */
  fatal: string | null;
  api: ApiClient;
  account: Account | null;
  /** False while the database opens and the stored account is restored. */
  ready: boolean;
  sync: SyncState;
  /** Bumped after any local write, so open screens re-read. */
  revision: number;
  /** Tells open screens their data changed. */
  touch: () => void;
  /**
   * Signs in. Throws UnsentWorkError (src/db/owner) when the account is from
   * another practice and the device holds the last one's unsent work; call
   * again with `discardUnsent` once the trainer has agreed to drop it.
   */
  signIn: (email: string, password: string, options?: { discardUnsent?: boolean }) => Promise<void>;
  signUp: (input: SignUpInput, options?: { discardUnsent?: boolean }) => Promise<void>;
  /**
   * The second half of a sign-in with two-step on: the token `signIn`'s
   * refusal carried, and the code from the trainer's phone.
   */
  verifyMfa: (mfaToken: string, code: string, options?: { discardUnsent?: boolean }) => Promise<void>;
  /**
   * Ends the session and takes the practice's data off this device.
   * `keepUnsent` leaves it all in place, for a trainer who chose to come back
   * for work the server has not taken yet.
   */
  signOut: (options?: { keepUnsent?: boolean }) => Promise<void>;
  /** Deletes the account on the server, then everything of it here. */
  deleteAccount: (password: string) => Promise<void>;
  /**
   * Opens the sample practice. Only a demo build has one; the welcome pages
   * offer it there and nowhere else.
   */
  enterDemo: () => Promise<void>;
  /**
   * Changes the stored account after the server changed what it describes —
   * the practice's currency, set during set-up before any money exists.
   */
  updateAccount: (patch: Partial<Pick<Account, 'currency' | 'display_name' | 'email'>>) => Promise<void>;
  syncNow: () => Promise<SyncReport | null>;
  prefs: Prefs;
  setPrefs: (patch: Partial<Omit<Prefs, 'language'>>) => void;
  /** The language in use, the phone's or the one chosen. */
  locale: Locale;
  /**
   * Whether choosing `language` turns the layout round, which on a phone
   * restarts the app: worth asking first.
   */
  languageRestarts: (language: LanguagePreference) => boolean;
  /** Changes the language, restarting where the layout has to turn round. */
  setLanguage: (language: LanguagePreference) => Promise<void>;
}

export interface SignUpInput {
  email: string;
  password: string;
  display_name: string;
  business_name?: string;
  currency?: string;
}

const AppContext = createContext<AppContextValue | null>(null);

/**
 * Where the API lives.
 *
 * The environment variable comes first because `localhost` on a phone is the
 * phone. Testing on a real device means pointing at the machine running the
 * API, and an env var is a flag on the dev-server command rather than an edit
 * to a checked-in file that then wants unstaging before every commit.
 *
 * EXPO_PUBLIC_ is Expo's own convention: it is inlined at build time, so this
 * works in a release build too.
 */
function baseUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL;
  if (fromEnv) return fromEnv.replace(/\/+$/, '');

  const configured = (Constants.expoConfig?.extra as { apiBaseUrl?: string } | undefined)?.apiBaseUrl;
  return configured ?? 'http://localhost:8080';
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [db, setDb] = useState<Database | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [ready, setReady] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [prefs, setPrefsState] = useState<Prefs>(DEFAULT_PREFS);
  const [sync, setSync] = useState<SyncState>({
    running: false, offline: false, lastSyncAt: null, pending: 0, failed: 0, error: null,
  });

  // Held in a ref so the API client, built once, can reach the current setter
  // without being rebuilt — rebuilding it would throw away the in-flight
  // refresh promise that keeps concurrent 401s from spending the token twice.
  const signedOut = useRef<() => void>(() => {});

  const api = useMemo(
    () => new ApiClient({
      baseUrl: baseUrl(),
      tokens: secureTokens,
      // Without it a reload of the web build ends the session and leaves the
      // practice's data in the browser with nobody signed in to clear it.
      cookieTransport: isWeb,
      onSignedOut: () => signedOut.current(),
    }),
    [],
  );

  const touch = useCallback(() => setRevision((r) => r + 1), []);

  const refreshCounts = useCallback(async (database: Database) => {
    // A badge is not worth a failure: the last count stands until the next.
    try {
      const counts = await waiting(database);
      setSync((s) => ({ ...s, ...counts }));
    } catch (cause) {
      console.warn('failed:', cause);
    }
  }, []);

  // Open the database and restore the signed-in account, in that order: the
  // account is stored locally so a launch with no signal still lands on the
  // roster rather than on a login screen.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let database: Database;
      try {
        database = await openDatabase();
      } catch (cause) {
        if (cancelled) return;
        setFatal(cause instanceof Error ? cause.message : String(cause));
        setReady(true);
        return;
      }
      if (cancelled) return;

      const storedPrefs = await getMeta(database, PREFS_KEY);
      let restored = DEFAULT_PREFS;
      if (storedPrefs) {
        try {
          restored = { ...DEFAULT_PREFS, ...(JSON.parse(storedPrefs) as Partial<Prefs>) };
        } catch {
          // A corrupt preference blob is not worth failing a launch over.
        }
      }
      if (cancelled) return;
      setPrefsState(restored);

      // The phone's language changed since the last launch, or this is the
      // first one on an Arabic phone: turn round before anything is drawn.
      const rtl = isRTL(resolveLanguage(restored.language, deviceLanguages));
      if (needsRestart(rtl) && (await getMeta(database, DIRECTION_KEY)) !== String(rtl)) {
        await setMeta(database, DIRECTION_KEY, String(rtl));
        try {
          await restartInto(rtl);
          return;
        } catch {
          // No way to restart here. The words are still right; the layout
          // follows at the next launch.
        }
      } else if (!needsRestart(rtl)) {
        await setMeta(database, DIRECTION_KEY, '');
      }

      if (DEMO) {
        await seedDemo(database);
        const entered = await getMeta(database, DEMO_ENTERED_KEY);
        if (cancelled) return;
        setDb(database);
        // The welcome pages first, the way a real first launch looks; once
        // the visitor has gone in, a reload goes straight back in.
        if (entered) setAccount(DEMO_ACCOUNT);
        await refreshCounts(database);
        setReady(true);
        return;
      }

      const stored = await getMeta(database, ACCOUNT_KEY);
      const lastSync = await getMeta(database, LAST_SYNC_KEY);
      const token = await secureTokens.refreshToken();

      if (cancelled) return;
      setDb(database);
      // Both halves must be present. A stored account with no token would show
      // a roster the app cannot refresh; a token with no account has nobody to
      // show it to.
      if (stored && token) {
        const known = JSON.parse(stored) as Account;
        // A device signed in before it learned whose data it holds: the
        // signed-in account's, by definition.
        await adoptDevice(database, known);
        if (cancelled) return;
        setAccount(known);
      }
      setSync((s) => ({ ...s, lastSyncAt: lastSync }));
      await refreshCounts(database);
      setReady(true);
    })().catch((cause: unknown) => {
      // It opened and then could not be read. Said on screen, because the
      // alternative is a launch that never ends.
      if (cancelled) return;
      setFatal(cause instanceof Error ? cause.message : String(cause));
      setReady(true);
    });
    return () => { cancelled = true; };
  }, [refreshCounts]);

  const signedIn = useRef(false);
  useEffect(() => { signedIn.current = account !== null; }, [account]);

  // The sync now running, so signing out can wait for it: a page of rows
  // written after the practice was cleared would put its clients back.
  const inFlight = useRef<Promise<unknown>>(Promise.resolve());

  const runSync = useCallback(async (): Promise<SyncReport | null> => {
    if (!db || !account) return null;
    // Nothing to sync with. The outbox still fills up, which is the point:
    // the badge shows what would be sent.
    if (DEMO) {
      const counts = await waiting(db);
      setSync((s) => ({ ...s, ...counts, running: false, offline: true, error: null }));
      return null;
    }

    setSync((s) => ({ ...s, running: true, error: null }));
    // The practice set-up answered offline goes first: the settings it
    // carries (the zone, the currency) are what the pull that follows should
    // already reflect.
    const setup = await flushSetup(db, api).catch(() => null);
    const report = await synchronise(db, api);
    if (!report.error && setup?.refused.length) {
      report.error = setup.refused[0]!.error.message;
      report.cause = setup.refused[0]!.error;
    }
    const at = new Date().toISOString();
    if (!report.offline) await setMeta(db, LAST_SYNC_KEY, at);

    const counts = await waiting(db);
    setSync({
      running: false,
      offline: report.offline,
      lastSyncAt: report.offline ? null : at,
      pending: counts.pending,
      failed: counts.failed,
      error: report.error ? describeError(report.cause ?? new Error(report.error), currentI18n()) : null,
    });
    // Rows arrived, so anything on screen is now stale.
    if (report.pulled > 0 || report.pushed > 0 || setup?.refused.length) touch();

    // Photos last, over a connection that just worked, and only once the rest
    // is on screen: the day's work is lines of text and must not wait behind
    // megabytes.
    if (!report.offline) {
      const landed = await uploadPhotos(db, api, photoFiles).catch(() => 0);
      report.pushed += landed;
      await refreshCounts(db);
      if (landed > 0) touch();
    }
    return report;
  }, [db, account, api, touch, refreshCounts]);

  const syncNow = useCallback((): Promise<SyncReport | null> => {
    const run = runSync().catch((cause: unknown) => {
      // The server's failures come back in the report. This is the device's
      // own, and it must not leave the badge turning for ever.
      console.warn('failed:', cause);
      setSync((s) => ({ ...s, running: false, error: describeError(cause, currentI18n()) }));
      return null;
    });
    inFlight.current = Promise.allSettled([inFlight.current, run]);
    return run;
  }, [runSync]);

  // Keep the mirror honest: on sign-in, on a timer, and whenever the trainer
  // brings the app back to the foreground — which is the moment they are most
  // likely to have walked back into signal.
  useEffect(() => {
    if (!db || !account) return;
    if (DEMO) return;

    void syncNow();
    const timer = setInterval(() => { void syncNow(); }, SYNC_INTERVAL_MS);
    const subscription = RNAppState.addEventListener('change', (status: AppStateStatus) => {
      if (status === 'active') void syncNow();
    });

    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [db, account, syncNow]);

  // Local writes change the outbox, so the indicator follows the revision.
  useEffect(() => {
    if (db) void refreshCounts(db);
  }, [db, revision, refreshCounts]);

  const persistAccount = useCallback(async (next: Account | null) => {
    setAccount(next);
    if (db) await setMeta(db, ACCOUNT_KEY, next ? JSON.stringify(next) : '');
  }, [db]);

  // Money is written in the account's currency, so it follows the practice's.
  useEffect(() => {
    if (!db || !account || DEMO) return;
    let cancelled = false;
    void withPracticeCurrency(db, account).then((next) => {
      if (next && !cancelled) return persistAccount(next);
      return undefined;
    }).catch((cause) => console.warn('failed:', cause));
    return () => { cancelled = true; };
  }, [db, account, revision, persistAccount]);

  /**
   * Makes this device the new account's before anything syncs (src/db/owner).
   *
   * If the trainer has not yet agreed to drop another practice's unsent
   * work, the new session is ended again — its tokens must not sit on a device
   * whose outbox belongs to someone else — and the question goes to the
   * screen.
   */
  const enter = useCallback(async (next: Account, discardUnsent: boolean, newPractice = false) => {
    // The sign-in screen is shown only once the database is open.
    if (!db) throw new Error(currentI18n().t('errors.storage'));
    let outcome: 'kept' | 'wiped';
    try {
      outcome = await claimDevice(db, next, { discardUnsent });
    } catch (cause) {
      await api.logout().catch(() => undefined);
      throw cause;
    }
    if (outcome === 'wiped') {
      setSync((s) => ({ ...s, lastSyncAt: null, error: null }));
      await refreshCounts(db);
      touch();
    }
    // Before the account is published, so the root gate's first look at it
    // already sends the owner of a brand-new practice to set it up.
    if (newPractice) await markSetupNeeded(db);
    await persistAccount(next);
  }, [db, api, persistAccount, refreshCounts, touch]);

  const signIn = useCallback(async (email: string, password: string, options: { discardUnsent?: boolean } = {}) => {
    const session = await api.login(email, password);
    await enter(session.account, options.discardUnsent === true);
  }, [api, enter]);

  const verifyMfa = useCallback(async (mfaToken: string, code: string, options: { discardUnsent?: boolean } = {}) => {
    const session: SessionResponse = await api.verifyMfa(mfaToken, code);
    await enter(session.account, options.discardUnsent === true);
  }, [api, enter]);

  const signUp = useCallback(async (input: SignUpInput, options: { discardUnsent?: boolean } = {}) => {
    // The device's zone, so the server's "today", "this month" and repeats
    // run on the trainer's clock rather than UTC.
    const timezone = deviceTimeZone();
    // Asked before the account exists (src/db/owner checkNewPractice): asked
    // after, agreeing would repeat a sign-up the server already took.
    if (!db) throw new Error(currentI18n().t('errors.storage'));
    await checkNewPractice(db, options);
    const session = await api.signup({ ...input, ...(timezone ? { timezone } : {}) });
    await enter(session.account, options.discardUnsent === true, true);
  }, [api, db, enter]);

  /** Takes the practice off this device, once nothing is still writing to it. */
  const erase = useCallback(async () => {
    if (!db) return;
    signedIn.current = false;
    await forgetWhenQuiet(db, inFlight.current, () => signedIn.current);
    // Exported files too. A file the system will not let go of must not stop
    // the sign-out.
    try { clearSharedFiles(); } catch { /* the system empties the cache */ }
    await sweepPhotoFiles(db, photoFiles).catch(() => undefined);
    setAccount(null);
    setSync({ running: false, offline: false, lastSyncAt: null, pending: 0, failed: 0, error: null });
    touch();
  }, [db, touch]);

  /**
   * Signs out.
   *
   * The practice's data goes with the session: a phone handed to someone else
   * must not still hold its clients' names, health answers and measurements.
   * The one exception is the trainer's own choice (`keepUnsent`). Work still
   * in the outbox is real work, and dropping it to be tidy would lose money
   * that was actually earned, so Settings asks first; what is kept stays
   * marked as this practice's, and another practice signing in starts clean
   * (src/db/owner).
   *
   * The server session is ended too, so the refresh token cannot be used
   * again. With no signal that cannot happen, and signing out still does.
   */
  const signOut = useCallback(async ({ keepUnsent = false }: { keepUnsent?: boolean } = {}) => {
    if (DEMO) {
      if (db) await db.execute('DELETE FROM meta WHERE key = ?', [DEMO_ENTERED_KEY]);
      setAccount(null);
      return;
    }
    await api.logout().catch(() => undefined);
    await secureTokens.clear();
    if (keepUnsent) await persistAccount(null);
    else await erase();
  }, [api, db, persistAccount, erase]);

  const deleteAccount = useCallback(async (password: string) => {
    await api.post('/v1/session/delete-account', { password });
    await secureTokens.clear();
    await erase();
  }, [api, erase]);

  const enterDemo = useCallback(async () => {
    if (!DEMO || !db) return;
    await setMeta(db, DEMO_ENTERED_KEY, new Date().toISOString());
    setAccount(DEMO_ACCOUNT);
  }, [db]);

  const updateAccount = useCallback(async (patch: Partial<Pick<Account, 'currency' | 'display_name' | 'email'>>) => {
    if (!account) return;
    const next = { ...account, ...patch };
    if (DEMO) { setAccount(next); return; }
    await persistAccount(next);
  }, [account, persistAccount]);

  signedOut.current = () => { void persistAccount(null); };

  const locale = resolveLanguage(prefs.language, deviceLanguages);

  const languageRestarts = useCallback(
    (language: LanguagePreference) => needsRestart(isRTL(resolveLanguage(language, deviceLanguages))), []);

  const setLanguage = useCallback(async (language: LanguagePreference) => {
    const next = { ...prefs, language };
    // Written before the restart, which would otherwise come up in the old one.
    if (db) await setMeta(db, PREFS_KEY, JSON.stringify(next));
    const rtl = isRTL(resolveLanguage(language, deviceLanguages));
    if (needsRestart(rtl)) {
      if (db) await setMeta(db, DIRECTION_KEY, String(rtl));
      try {
        await restartInto(rtl);
        return;
      } catch {
        // As at launch: the words now, the layout at the next one.
      }
    }
    setPrefsState(next);
  }, [db, prefs]);

  const setPrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefsState((current) => {
      const next = { ...current, ...patch };
      // The choice holds until the app closes either way.
      if (db) setMeta(db, PREFS_KEY, JSON.stringify(next)).catch((cause) => console.warn('failed:', cause));
      return next;
    });
  }, [db]);

  const value = useMemo<AppContextValue>(
    () => ({
      db, api, account, ready, fatal, sync, revision, touch, signIn, verifyMfa, signUp, signOut,
      deleteAccount, enterDemo, updateAccount,
      syncNow, prefs, setPrefs, locale, languageRestarts, setLanguage,
    }),
    [db, api, account, ready, fatal, sync, revision, touch, signIn, verifyMfa, signUp, signOut,
      deleteAccount, enterDemo, updateAccount,
      syncNow, prefs, setPrefs, locale, languageRestarts, setLanguage],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** What this device still has to send: the outbox, photos, and settings answered offline. */
async function waiting(db: Database): Promise<{ pending: number; failed: number }> {
  const counts = await outbox.counts(db);
  const photos = await photoCounts(db);
  return {
    pending: counts.pending + photos.waiting + (await pendingSetup(db)).length,
    failed: counts.failed + photos.failed,
  };
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside <AppProvider>');
  return value;
}

export interface QueryResult<T> {
  data: T | null;
  loading: boolean;
  error: Error | null;
  reload: () => void;
}

/**
 * Runs a local read and re-runs it when the data changes.
 *
 * There is no cache and no subscription machinery: these queries hit an
 * on-device SQLite file with a few thousand rows in it, so re-running one is
 * cheaper than the bookkeeping that would avoid re-running it.
 */
export function useQuery<T>(
  run: (db: Database) => Promise<T>,
  deps: React.DependencyList = [],
): QueryResult<T> {
  // The language too: names, dates and nudges come out of a query in words.
  const { db, revision, locale } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [local, setLocal] = useState(0);

  // The caller passes a fresh closure each render; the dependency list they
  // give is what decides when it actually re-runs.
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    if (!db) return;
    let cancelled = false;
    setLoading(true);
    runRef.current(db)
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause : new Error(String(cause)));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, revision, local, locale, ...deps]);

  const reload = useCallback(() => setLocal((n) => n + 1), []);
  // Said by the screen itself, whatever the caller does with `error`: a query
  // that failed and one that found nothing both leave `data` empty.
  useReadFailure(useId(), error, reload);
  // Still loading, as far as a screen can say: "not on this device" would be
  // untrue of a row that could not be read.
  return { data, loading: loading || (error !== null && data === null), error, reload };
}

export interface RemoteResult<T> {
  data: T | null;
  loading: boolean;
  /** No connection: this is the server's to answer, so there is nothing to show. */
  offline: boolean;
  error: Error | null;
  reload: () => void;
}

/**
 * Reads something only the server knows — the signed-in devices, whether
 * two-step is on. Not cached: a stale answer about who is signed in to an
 * account is worse than none. The demo, which has no server, shows `sample`.
 */
export function useRemote<T>(load: (api: ApiClient) => Promise<T>, sample: T): RemoteResult<T> {
  const { api } = useApp();
  const [state, setState] = useState<Omit<RemoteResult<T>, 'reload'>>({
    data: DEMO ? sample : null, loading: !DEMO, offline: false, error: null,
  });
  const [attempt, setAttempt] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (DEMO) return;
    let cancelled = false;
    setState((s) => ({ ...s, loading: true }));
    loadRef.current(api)
      .then((data) => { if (!cancelled) setState({ data, loading: false, offline: false, error: null }); })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setState((s) => ({
          ...s, loading: false, offline: cause instanceof NetworkError,
          error: cause instanceof Error ? cause : new Error(String(cause)),
        }));
      });
    return () => { cancelled = true; };
  }, [api, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reload };
}
