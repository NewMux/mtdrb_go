/**
 * The browser's version: a page has no files, and the address of a chosen
 * photo dies with the tab. The picture itself is kept as the "name", in the
 * local database with the row that describes it, and goes when the row does.
 */

import type { PhotoFiles } from '@/features/photos';

export const photoFiles: PhotoFiles = {
  async keep(_id, uri) {
    const blob = await (await fetch(uri)).blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error('the photo could not be read'));
      reader.readAsDataURL(blob);
    });
  },
  uri: (name) => name,
  drop() {},
  list: () => [],
};
