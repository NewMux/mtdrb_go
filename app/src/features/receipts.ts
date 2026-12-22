/** Receipts: a photograph of the paper, kept with the expense (src/features/media.ts). */

import type { ApiClient } from '@/api/client';
import { mediaAddress, putImage, type PickedImage } from './media';

/** Uploads a photograph and returns the id to file it under. */
export async function uploadReceipt(api: ApiClient, image: PickedImage, fetchImpl?: typeof fetch): Promise<string> {
  const id = await putImage(api, 'receipt', image, { fetchImpl });
  await api.post(`/v1/media/${id}/confirm`, {});
  return id;
}

/** A short-lived address to look at a receipt, or null for one no longer kept. */
export async function receiptUrl(api: ApiClient, mediaId: string): Promise<string | null> {
  return (await mediaAddress(api, mediaId))?.url ?? null;
}
