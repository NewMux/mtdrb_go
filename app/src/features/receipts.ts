/**
 * Receipts: a photograph of the paper, kept with the expense.
 *
 * The bytes go straight from the phone to storage. The API only hands out an
 * address to put them at, and is told when they are there (ADR 0003), so a
 * receipt — which can name a client or a landlord — never passes through it.
 */

import { ApiError, NetworkError, type ApiClient } from '@/api/client';

/** What the server accepts for a receipt, and how large (internal/media). */
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', webp: 'image/webp',
};
export const MAX_RECEIPT_BYTES = 15 * 1024 * 1024;

export interface PickedImage {
  uri: string;
  mimeType?: string | null;
}

/** The image's type, from the picker or else from its name. */
export function receiptType(image: PickedImage): string | null {
  const said = image.mimeType?.toLowerCase();
  if (said && Object.values(TYPES).includes(said)) return said;
  if (said === 'image/jpg') return 'image/jpeg';
  const ext = /\.([a-z0-9]+)(?:$|\?)/i.exec(image.uri)?.[1]?.toLowerCase() ?? '';
  return TYPES[ext] ?? null;
}

export type ReceiptProblem = 'type' | 'size' | 'upload';

export class ReceiptError extends Error {
  constructor(readonly problem: ReceiptProblem) {
    super(`receipt: ${problem}`);
    this.name = 'ReceiptError';
  }
}

/** Uploads a photograph and returns the id to file it under. */
export async function uploadReceipt(
  api: ApiClient, image: PickedImage, fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<string> {
  const contentType = receiptType(image);
  if (!contentType) throw new ReceiptError('type');
  const blob = await (await fetchImpl(image.uri)).blob();
  if (blob.size === 0) throw new ReceiptError('upload');
  if (blob.size > MAX_RECEIPT_BYTES) throw new ReceiptError('size');

  const target = await api.post<{ object: { id: string }; upload_url: string; headers: Record<string, string> }>(
    '/v1/media/uploads', { kind: 'receipt', content_type: contentType, byte_size: blob.size },
  );
  let stored: Response;
  try {
    stored = await fetchImpl(target.upload_url, { method: 'PUT', headers: target.headers, body: blob });
  } catch (cause) {
    throw new NetworkError(cause);
  }
  if (!stored.ok) throw new ReceiptError('upload');
  await api.post(`/v1/media/${target.object.id}/confirm`, {});
  return target.object.id;
}

/** A short-lived address to look at a receipt, or null for one no longer kept. */
export async function receiptUrl(api: ApiClient, mediaId: string): Promise<string | null> {
  try {
    return (await api.get<{ url: string }>(`/v1/media/${mediaId}/download`)).url;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return null;
    throw cause;
  }
}
