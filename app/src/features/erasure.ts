/**
 * Erasing a client: the answer to "delete everything you have about me".
 *
 * Online and the owner's only. The server does it in one step and says what
 * it removed and what it kept (internal/erasure); this device then forgets
 * the client at once, and every other one does as it next syncs.
 */

import type { Database } from '@/db/types';
import type { ApiClient } from '@/api/client';
import { forgetClient } from '@/db/forget';
import type { components } from '@/api/schema';

export type Erasure = components['schemas']['Erasure'];

export interface ErasePreview {
  name: string;
  /** Issued and not fully paid: still owed after the name is gone. */
  openInvoices: number;
  unusedCredits: number;
  /** Booked and not yet marked: these are cancelled. */
  bookings: number;
}

/** What to say before asking. Null for a client already gone. */
export async function erasePreview(db: Database, clientId: string): Promise<ErasePreview | null> {
  return db.selectOne<ErasePreview>(
    `SELECT c.full_name AS name,
            (SELECT count(*) FROM invoices WHERE client_id = c.id AND deleted_at IS NULL AND status IN ('issued', 'partially_paid')) AS openInvoices,
            (SELECT coalesce(sum(max(credits_remaining, 0)), 0) FROM packages WHERE client_id = c.id AND status = 'active') AS unusedCredits,
            (SELECT count(*) FROM session_attendees WHERE client_id = c.id AND status = 'scheduled') AS bookings
       FROM clients c WHERE c.id = ? AND c.deleted_at IS NULL`,
    [clientId],
  );
}

/** Whether what was typed is the client's name, by the server's rule: case and spacing aside. */
export function nameMatches(typed: string, name: string): boolean {
  const plain = (s: string) => s.trim().split(/\s+/).join(' ').toLowerCase();
  return plain(typed) !== '' && plain(typed) === plain(name);
}

export async function eraseClient(db: Database, api: ApiClient, clientId: string, name: string): Promise<Erasure> {
  const done = await api.post<Erasure>(`/v1/clients/${clientId}/erase`, { full_name: name });
  await db.transaction(async () => {
    await forgetClient(db, clientId);
    // What the server now holds. The next sync brings the same row.
    await db.execute(
      `UPDATE clients SET full_name = 'Erased client', email = NULL, phone = NULL, date_of_birth = NULL,
              emergency_contact_name = NULL, emergency_contact_phone = NULL, notes = '', tag_ids = '[]',
              status = 'archived', deleted_at = ? WHERE id = ?`,
      [done.erased_at, clientId],
    );
  });
  return done;
}
