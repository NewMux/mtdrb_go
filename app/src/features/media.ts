/**
 * Photographs on their way to storage: receipts, progress photos, the logo.
 *
 * The bytes go straight from the phone to storage. The API only hands out an
 * address to put them at, and is told when they are there (ADR 0003), so a
 * picture that can name or show a client never passes through it.
 */

import { ApiError, NetworkError, type ApiClient } from '@/api/client';

export interface PickedImage {
  uri: string;
  mimeType?: string | null;
}

export type ImageKind = 'receipt' | 'progress_photo' | 'logo';

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', webp: 'image/webp',
};
const ALL = Object.values(TYPES);

/** What the server accepts of each kind, and how large (internal/media). */
export const ACCEPTS: Record<ImageKind, { types: string[]; maxBytes: number }> = {
  receipt: { types: ALL, maxBytes: 15 * 1024 * 1024 },
  progress_photo: { types: ALL, maxBytes: 15 * 1024 * 1024 },
  // Shown on a web page that opens in any browser, and most cannot show HEIC.
  logo: { types: ['image/jpeg', 'image/png', 'image/webp'], maxBytes: 5 * 1024 * 1024 },
};

/** The image's type, from the picker or else from its name. */
export function imageType(image: PickedImage): string | null {
  const said = image.mimeType?.toLowerCase();
  if (said && ALL.includes(said)) return said;
  if (said === 'image/jpg') return 'image/jpeg';
  const ext = /\.([a-z0-9]+)(?:$|\?)/i.exec(image.uri)?.[1]?.toLowerCase() ?? '';
  return TYPES[ext] ?? null;
}

export type ImageProblem = 'type' | 'size' | 'upload';

export class ImageError extends Error {
  constructor(readonly problem: ImageProblem) {
    super(`image: ${problem}`);
    this.name = 'ImageError';
  }
}

/**
 * How long one picture may take. Android waits for ever on a connection that
 * has gone quiet, and the photos behind it would wait with it until the app
 * was restarted. Long enough for the largest at a slow phone's speed.
 */
const UPLOAD_MS = 5 * 60_000;

export const plainFetch: typeof fetch = (input, init) => fetch(input, init);

/** Puts an image in storage and returns its id. Not yet confirmed: whoever files it does that. */
export async function putImage(
  api: ApiClient, kind: ImageKind, image: PickedImage,
  { clientId, fetchImpl = plainFetch }: { clientId?: string; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const contentType = imageType(image);
  if (!contentType || !ACCEPTS[kind].types.includes(contentType)) throw new ImageError('type');
  const blob = await (await fetchImpl(image.uri)).blob();
  if (blob.size === 0) throw new ImageError('upload');
  if (blob.size > ACCEPTS[kind].maxBytes) throw new ImageError('size');

  const target = await api.post<{ object: { id: string }; upload_url: string; headers: Record<string, string> }>(
    '/v1/media/uploads',
    { kind, content_type: contentType, byte_size: blob.size, ...(clientId ? { client_id: clientId } : {}) },
  );
  let stored: Response;
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), UPLOAD_MS);
  try {
    stored = await fetchImpl(target.upload_url, { method: 'PUT', headers: target.headers, body: blob, signal: giveUp.signal });
  } catch (cause) {
    throw new NetworkError(cause);
  } finally {
    clearTimeout(timer);
  }
  if (!stored.ok) throw new ImageError('upload');
  return target.object.id;
}

export interface MediaAddress { url: string; expiresAt: string }

/** A short-lived address to look at a stored file, or null for one no longer kept. */
export async function mediaAddress(api: ApiClient, mediaId: string): Promise<MediaAddress | null> {
  try {
    const got = await api.get<{ url: string; expires_at: string }>(`/v1/media/${mediaId}/download`);
    return { url: got.url, expiresAt: got.expires_at };
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return null;
    throw cause;
  }
}
