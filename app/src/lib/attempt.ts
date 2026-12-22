/**
 * Doing something a trainer asked for, when it may fail.
 *
 * The rules for every button, apart from React so they can be tested: a
 * failure is always said and never thrown past the button, a second attempt
 * takes the last failure off the screen, and a button that is busy ignores a
 * second tap and is always free again afterwards.
 */

export interface Reporter {
  /** A new attempt begins: whatever the last one said no longer applies. */
  clear: () => void;
  /** Says why it failed, in the trainer's words. */
  fail: (cause: unknown) => void;
}

/** The system share sheet, closed without sending: the browser calls that an error, and it is not one. */
export function cancelled(cause: unknown): boolean {
  return cause instanceof Error && cause.name === 'AbortError';
}

/** Runs `work`; true when it finished, false when it failed and was said. */
export async function attempt(work: () => unknown, reporter: Reporter): Promise<boolean> {
  reporter.clear();
  try {
    await work();
    return true;
  } catch (cause) {
    if (!cancelled(cause)) reporter.fail(cause);
    return false;
  }
}

/**
 * Lets one piece of work through at a time. A phone reports a double tap as
 * two presses, both before the button has been drawn disabled, and two of the
 * same payment is not a mistake to leave to the drawing.
 */
export function oneAtATime(onBusy: (busy: boolean) => void): (work: () => Promise<boolean>) => Promise<boolean> {
  let running = false;
  return async (work) => {
    if (running) return false;
    running = true;
    onBusy(true);
    try {
      return await work();
    } finally {
      running = false;
      onBusy(false);
    }
  };
}

/** What a screen could not read, and how to ask for each again. */
export type FailedReads = ReadonlyMap<string, () => void>;

/** The same map when nothing changed, so a screen that is fine never redraws. */
export function withRead(reads: FailedReads, id: string, retry: (() => void) | null): FailedReads {
  if (reads.get(id) === (retry ?? undefined)) return reads;
  const next = new Map(reads);
  if (retry) next.set(id, retry);
  else next.delete(id);
  return next;
}
