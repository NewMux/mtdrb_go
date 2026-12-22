/**
 * Progress photos waiting to upload.
 *
 * The camera leaves its picture in a cache the system empties when it likes,
 * so one taken in a basement would be gone by the time there was signal. It
 * is copied here until storage has it, and deleted the moment it does.
 */

import { Directory, File, Paths } from 'expo-file-system';

import type { PhotoFiles } from '@/features/photos';

const waiting = () => new Directory(Paths.document, 'progress-photos');

export const photoFiles: PhotoFiles = {
  async keep(id, uri, extension) {
    waiting().create({ intermediates: true, idempotent: true });
    const name = `${id}.${extension}`;
    new File(uri).copy(new File(waiting(), name));
    return name;
  },
  // From the name each time: the app's own directory moves when it updates.
  uri: (name) => new File(waiting(), name).uri,
  drop(name) {
    const file = new File(waiting(), name);
    if (file.exists) file.delete();
  },
  list() {
    const dir = waiting();
    return dir.exists ? dir.list().map((f) => decodeURIComponent(f.uri.replace(/\/$/, '').split('/').pop()!)) : [];
  },
};
