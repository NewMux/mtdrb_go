/** Progress photos: the upload queue, and choosing which two to compare. */
import { MemoryDatabase, memoryTokens, stubFetch } from './support';
import { ApiClient } from '@/api/client';
import { unsentCount } from '@/db/owner';
import {
  busiestPose, changesBetween, clientPhotos, correctPhoto, deletePhoto, discardPhoto, failedPhotos, movePair, nearestStop,
  photoById, photoCounts, queuePhoto, retryPhoto, sweepPhotoFiles, uploadPhotos, type PhotoFiles,
} from '@/features/photos';
import type { BodyReading } from '@/features/measurements';
import { enqueue } from '@/sync/outbox';

/** A device's photo directory. */
function memoryFiles() {
  const held = new Set<string>();
  const files: PhotoFiles = {
    keep: async (id, _uri, ext) => { held.add(`${id}.${ext}`); return `${id}.${ext}`; },
    uri: (name) => `file:///photos/${name}`,
    drop: (name) => { held.delete(name); },
    list: () => [...held],
  };
  return { files, held };
}

/** The API and storage: `online` and `answer` change what they say. */
function world() {
  const state = {
    online: true,
    /** Refuses the call that files the photo, when set. */
    refuse: null as { status: number; code: string } | null,
    missing: new Set<string>(),
    puts: 0,
    /** How the server says a photo is filed; left out, as it was sent. */
    filed: {} as Record<string, string>,
    /** What happens while the photo is being filed. */
    onFile: () => {},
  };
  const { fetch, calls } = stubFetch((url) => {
    if (!state.online) throw new TypeError('Network request failed');
    if (url.endsWith('/media/uploads')) return { status: 201, body: { object: { id: `m${state.puts + 1}` }, upload_url: 'https://store.test/put', headers: {} } };
    if (url.endsWith('/photos') && state.refuse) return { status: state.refuse.status, body: { error: { code: state.refuse.code, message: 'no' } } };
    if (url.endsWith('/photos')) { state.onFile(); return { status: 201, body: state.filed }; }
    return { status: 200, body: {} };
  });
  const api = new ApiClient({ baseUrl: 'https://api.test', tokens: memoryTokens(), fetchImpl: fetch });
  const raw = (async (url: string) => {
    if (url.startsWith('file:')) {
      if (state.missing.has(url)) throw new TypeError('no such file');
      return { ok: true, blob: async () => new Blob(['picture']) } as Response;
    }
    if (!state.online) throw new TypeError('Network request failed');
    state.puts++;
    return { ok: true } as Response;
  }) as unknown as typeof fetch;
  const paths = () => calls.map((c) => `${c.init?.method ?? 'GET'} ${c.url.replace('https://api.test', '')}`);
  return { state, api, raw, calls, paths };
}

const image = { uri: 'file:///cache/a.jpg', mimeType: 'image/jpeg' };

describe('the photo queue', () => {
  let db: MemoryDatabase;
  beforeEach(async () => {
    db = new MemoryDatabase();
    await db.execute(`INSERT INTO clients (id, full_name) VALUES ('c1', 'Dana Rivers')`);
  });
  afterEach(() => { db.close(); });
  const take = (files: PhotoFiles, takenOn = '2026-05-01') => queuePhoto(db, files, { clientId: 'c1', pose: 'front', takenOn, image });

  it('keeps a photo taken with no signal, and sends it once there is some', async () => {
    const { files, held } = memoryFiles();
    const w = world();
    w.state.online = false;
    const id = await take(files);
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(0);
    expect(await clientPhotos(db, 'c1')).toMatchObject([{ id, state: 'waiting', mediaId: null, file: `${id}.jpeg` }]);
    // Signing out would lose it, so it counts as unsent work.
    expect(await unsentCount(db)).toBe(1);

    w.state.online = true;
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(1);
    expect(await clientPhotos(db, 'c1')).toEqual([
      { id, clientId: 'c1', pose: 'front', takenOn: '2026-05-01', mediaId: 'm1', file: null, state: 'stored' },
    ]);
    expect(w.paths().slice(-2)).toEqual(['POST /v1/media/uploads', 'POST /v1/clients/c1/photos']);
    expect(JSON.parse(String(w.calls.at(-1)!.init!.body))).toEqual({ id, media_id: 'm1', pose: 'front', taken_on: '2026-05-01' });
    expect(JSON.parse(String(w.calls.at(-2)!.init!.body))).toMatchObject({ kind: 'progress_photo', client_id: 'c1' });
    // Nothing of it is left on the device.
    expect([...held]).toEqual([]);
    expect(await unsentCount(db)).toBe(0);
  });

  it('does not send the picture twice when only the filing failed', async () => {
    const { files } = memoryFiles();
    const w = world();
    await take(files);
    w.state.refuse = { status: 503, code: 'unavailable' };
    await uploadPhotos(db, w.api, files, w.raw);
    expect(await photoCounts(db)).toEqual({ waiting: 1, failed: 0 });
    w.state.refuse = null;
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(1);
    expect(w.state.puts).toBe(1);
  });

  it('sends the picture again when storage never had it', async () => {
    const { files } = memoryFiles();
    const w = world();
    await take(files);
    w.state.refuse = { status: 409, code: 'upload_incomplete' };
    await uploadPhotos(db, w.api, files, w.raw);
    w.state.refuse = null;
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(1);
    expect(w.state.puts).toBe(2);
  });

  it('sets a refused photo aside and sends the ones behind it', async () => {
    const { files } = memoryFiles();
    const w = world();
    const lost = await take(files);
    w.state.missing.add(files.uri(`${lost}.jpeg`));
    await take(files, '2026-05-02');
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(1);
    expect(await failedPhotos(db)).toEqual([{ id: lost, clientName: 'Dana Rivers', takenOn: '2026-05-01', problem: 'file' }]);
    // Not tried again until the trainer says so.
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(0);
    w.state.missing.clear();
    await retryPhoto(db, lost);
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(1);

    const refused = await take(files);
    w.state.refuse = { status: 404, code: 'not_found' };
    await uploadPhotos(db, w.api, files, w.raw);
    expect((await photoById(db, refused))?.state).toBe('failed');
    expect((await failedPhotos(db))[0]?.problem).toBe('client');
    await discardPhoto(db, w.api, files, refused);
    // Its picture did reach storage, and is taken out of there.
    expect(w.paths().at(-1)).toMatch(/^DELETE \/v1\/media\/m/);
    expect(files.list()).toEqual([]);
  });

  it('waits for a client the server has not been told about', async () => {
    const { files } = memoryFiles();
    const w = world();
    await enqueue(db, 'op1', 'client.create', { id: 'c1', full_name: 'Dana Rivers' });
    await take(files);
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(0);
    expect(w.calls).toEqual([]);
    await db.execute('DELETE FROM outbox');
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(1);
  });

  it('runs one upload at a time', async () => {
    const { files } = memoryFiles();
    const w = world();
    await take(files);
    await Promise.all([uploadPhotos(db, w.api, files, w.raw), uploadPhotos(db, w.api, files, w.raw)]);
    expect(w.state.puts).toBe(1);
  });

  it('takes back a picture discarded while it was going up', async () => {
    const { files } = memoryFiles();
    const w = world();
    const id = await take(files);
    const raw = (async (url: string, init?: RequestInit) => {
      if (url.startsWith('https:')) await discardPhoto(db, w.api, files, id);
      return w.raw(url, init);
    }) as unknown as typeof fetch;
    expect(await uploadPhotos(db, w.api, files, raw)).toBe(0);
    expect(w.paths().at(-1)).toBe('DELETE /v1/media/m1');
    expect(await clientPhotos(db, 'c1')).toEqual([]);
  });

  it('files what the trainer last said, when a try whose answer was lost filed something else', async () => {
    const { files } = memoryFiles();
    const w = world();
    const id = await take(files);
    w.state.refuse = { status: 503, code: 'unavailable' };
    await uploadPhotos(db, w.api, files, w.raw);
    await correctPhoto(db, w.api, id, { pose: 'side', takenOn: '2026-05-01' });
    // The first try had landed after all, so the server answers with that.
    w.state.refuse = null;
    w.state.filed = { pose: 'front', taken_on: '2026-05-01' };
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(1);
    expect(w.paths().at(-1)).toBe(`PATCH /v1/clients/c1/photos/${id}`);
    expect(JSON.parse(String(w.calls.at(-1)!.init!.body))).toEqual({ pose: 'side', taken_on: '2026-05-01' });
    expect(await photoById(db, id)).toMatchObject({ pose: 'side', state: 'stored' });
  });

  it('deletes a photo discarded while it was being filed, so no sync brings it back', async () => {
    const { files } = memoryFiles();
    const w = world();
    const id = await take(files);
    w.state.onFile = () => { void db.execute('DELETE FROM photo_queue WHERE id = ?', [id]); };
    expect(await uploadPhotos(db, w.api, files, w.raw)).toBe(0);
    expect(w.paths().at(-1)).toBe('DELETE /v1/media/m1');
    expect(await photoById(db, id)).toBeNull();
  });

  it('does not say a photo is deleted while its picture is still in storage', async () => {
    const { files } = memoryFiles();
    const w = world();
    const id = await take(files);
    w.state.refuse = { status: 503, code: 'unavailable' };
    await uploadPhotos(db, w.api, files, w.raw);
    w.state.online = false;
    await expect(deletePhoto(db, w.api, files, id)).rejects.toThrow();
    expect((await photoById(db, id))?.state).toBe('waiting');
    w.state.online = true;
    await deletePhoto(db, w.api, files, id);
    expect(w.paths().at(-1)).toBe('DELETE /v1/media/m1');
    expect(await photoById(db, id)).toBeNull();
    expect(files.list()).toEqual([]);
  });

  it('does not sweep up a photo still being saved', async () => {
    const { files, held } = memoryFiles();
    const slow: PhotoFiles = {
      ...files,
      keep: async (...args) => {
        const name = await files.keep(...args);
        await sweepPhotoFiles(db, files);
        return name;
      },
    };
    const id = await take(slow);
    expect([...held]).toEqual([`${id}.jpeg`]);
  });

  it('gives up on a picture storage never finishes taking', async () => {
    const { files } = memoryFiles();
    const w = world();
    await take(files);
    const raw = (async (url: string, init?: RequestInit) => {
      if (url.startsWith('file:')) return w.raw(url, init);
      return new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('aborted')));
        jest.advanceTimersByTime(10 * 60_000);
      });
    }) as unknown as typeof fetch;
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    try {
      expect(await uploadPhotos(db, w.api, files, raw)).toBe(0);
    } finally {
      jest.useRealTimers();
    }
    expect(await photoCounts(db)).toEqual({ waiting: 1, failed: 0 });
  });

  it('refuses what is not a photograph, and sweeps up pictures nothing needs', async () => {
    const { files, held } = memoryFiles();
    await expect(queuePhoto(db, files, { clientId: 'c1', pose: 'front', takenOn: '2026-05-01', image: { uri: 'a.gif' } }))
      .rejects.toMatchObject({ problem: 'type' });
    const id = await take(files);
    held.add('stray.jpeg');
    await sweepPhotoFiles(db, files);
    expect([...held]).toEqual([`${id}.jpeg`]);
  });

  it('corrects and deletes: here while it waits, on the server once stored', async () => {
    const { files } = memoryFiles();
    const w = world();
    const id = await take(files);
    await correctPhoto(db, w.api, id, { pose: 'back', takenOn: '2026-04-30' });
    expect(w.calls).toEqual([]);
    await uploadPhotos(db, w.api, files, w.raw);
    const stored = (await photoById(db, id))!;
    expect(stored).toMatchObject({ pose: 'back', takenOn: '2026-04-30', state: 'stored' });

    w.state.online = false;
    await expect(deletePhoto(db, w.api, files, id)).rejects.toThrow();
    expect(await photoById(db, id)).not.toBeNull();
    w.state.online = true;
    await deletePhoto(db, w.api, files, id);
    expect(w.paths().at(-1)).toBe(`DELETE /v1/clients/c1/photos/${id}`);
    expect(await photoById(db, id)).toBeNull();
  });
});

describe('comparing two photos', () => {
  it('puts a finger on the nearest stop', () => {
    expect([-0.4, 0, 0.3, 0.9, 2].map((f) => nearestStop(f, 5))).toEqual([0, 0, 1, 4, 4]);
  });

  it('never lets the two ends meet or cross', () => {
    expect(movePair([0, 3], 0, 2, 5)).toEqual([2, 3]);
    expect(movePair([0, 3], 0, 4, 5)).toEqual([2, 3]);
    expect(movePair([1, 3], 1, 0, 5)).toEqual([1, 2]);
    expect(movePair([1, 3], 1, 9, 5)).toEqual([1, 4]);
    expect(movePair([0, 1], 0, -1, 2)).toEqual([0, 1]);
  });

  it('opens on the pose with the most to show', () => {
    const p = (pose: 'front' | 'side' | 'back') => ({ id: pose, clientId: 'c', pose, takenOn: '', mediaId: 'm', file: null, state: 'stored' as const });
    expect(busiestPose([])).toBe('front');
    expect(busiestPose([p('front'), p('back'), p('back')])).toBe('back');
  });

  it('says what was measured around both days, and nothing it cannot', () => {
    const r = (measuredOn: string, weightGrams: number | null, circumferences: Record<string, number> = {}): BodyReading =>
      ({ id: measuredOn, measuredOn, weightGrams, bodyFatBP: null, circumferences, notes: '' });
    const readings = [
      r('2026-01-03', 90_000, { waist: 950 }), r('2026-01-20', 89_000), r('2026-04-02', 85_000, { waist: 910, neck: 380 }),
    ];
    expect(changesBetween(readings, '2026-01-01', '2026-04-05')).toEqual([
      { metric: 'body_weight', site: null, from: 90_000, to: 85_000 },
      { metric: 'circumference', site: 'waist', from: 950, to: 910 },
    ]);
    // Too long after the last reading, and one reading for both days.
    expect(changesBetween(readings, '2026-01-01', '2026-06-01')).toEqual([]);
    expect(changesBetween(readings, '2026-01-02', '2026-01-04')).toEqual([]);
  });
});
