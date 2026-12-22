import { MemoryDatabase } from './support';
import { validIban } from '@/features/onboarding';
import { archivePaymentMethod, paymentMethods, practiceProfile, saveSettings } from '@/features/settings';
import { migrate } from '@/db/migrate';
import { DEMO_ACCOUNT, seedDemo } from '@/demo/seed';
import { needsSetup, setupChecklist } from '@/features/onboarding';
import { localDay } from '@/lib/day';
import { listRecurring } from '@/features/recurring';
import { atRisk, practiceInsights } from '@/features/retention';

/**
 * The demo builds its device the way a phone does — the versioned migrations
 * from a bare database — and seeds it with the same SQL the screens read.
 */
describe('the demo device', () => {
  it('migrates from nothing and seeds a practice with history', async () => {
    const db = new MemoryDatabase({ baseOnly: true });
    await migrate(db);
    await seedDemo(db);

    const clients = await db.selectOne<{ n: number }>('SELECT count(*) AS n FROM clients');
    expect(clients?.n).toBeGreaterThan(0);

    // Seeded days are local days, like the ones the app writes.
    const workouts = await db.select<{ performed_on: string; created_at: string }>(
      'SELECT performed_on, created_at FROM workout_sessions',
    );
    expect(workouts.length).toBeGreaterThan(0);
    for (const w of workouts) expect(w.performed_on).toBe(localDay(new Date(w.created_at)));

    // Seeding again is a no-op, as it is on every launch of the demo.
    await seedDemo(db);
    expect((await db.selectOne<{ n: number }>('SELECT count(*) AS n FROM clients'))?.n).toBe(clients?.n);
    db.close();
  });

  it('is a practice already set up, with the set-up checklist part done', async () => {
    const db = new MemoryDatabase({ baseOnly: true });
    await migrate(db);
    await seedDemo(db);

    const settings = await db.selectOne<{ business_name: string; onboarded_at: string | null }>(
      'SELECT business_name, onboarded_at FROM settings',
    );
    expect(settings?.business_name).toBe('Rivera Strength');
    expect(settings?.onboarded_at).not.toBeNull();
    expect(await needsSetup(db, { ...DEMO_ACCOUNT, role: 'owner' })).toBe(false);

    // Everything but sharing an invoice, which needs a server to make the link.
    const list = await setupChecklist(db);
    expect(list.items.filter((i) => !i.done).map((i) => i.key)).toEqual(['invoice']);
    db.close();
  });

  it('has something behind every insight, and invoices that repeat', async () => {
    const db = new MemoryDatabase();
    await seedDemo(db);
    const repeats = await listRecurring(db);
    expect(repeats.map((r) => r.clientName).sort()).toEqual(['Dana Rivers', 'Leo Martins']);
    for (const r of repeats) expect(r.nextRunOn! > localDay()).toBe(true);
    const risks = await atRisk(db);
    expect(risks.find((c) => c.name === "Tom O'Brien")?.reasons[0]?.kind).toBe('inactive');
    const i = await practiceInsights(db, 6);
    expect(i.retention.of).toBeGreaterThan(0);
    expect(i.busiest.length).toBeGreaterThan(0);
    expect(i.collected.length).toBeGreaterThan(0);
    db.close();
  });

  it('says how it is paid and what it asks about cancelling, without undoing a change', async () => {
    const db = new MemoryDatabase();
    await seedDemo(db);
    const [method, ...others] = await paymentMethods(db);
    expect(others).toEqual([]);
    expect(validIban(method!.details!.iban!)).toBe(true);
    expect((await practiceProfile(db))?.cancellationPolicy).not.toBe('');

    await archivePaymentMethod(db, method!.id);
    await saveSettings(db, null, { cancellation_policy: '' });
    await seedDemo(db);
    expect(await paymentMethods(db)).toEqual([]);
    expect((await practiceProfile(db))?.cancellationPolicy).toBe('');
    db.close();
  });
});
