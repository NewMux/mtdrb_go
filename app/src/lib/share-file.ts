/** Hands a text file to the system's share sheet: Files, Mail, a spreadsheet. */

import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { withBom } from './bom';

/** Its own corner of the cache, so that it can be emptied. */
const shared = () => new Directory(Paths.cache, 'shared');

/** Deletes what was shared: the books must not stay on a phone signed out of. */
export function clearSharedFiles(): void {
  const dir = shared();
  if (dir.exists) dir.delete();
}

export async function shareTextFile(name: string, text: string, mimeType = 'text/csv'): Promise<void> {
  // The cache, not documents: the app keeps no copy of the books. The next
  // export clears this one rather than the end of the sheet, because the app
  // it was handed to may still be reading it.
  clearSharedFiles();
  shared().create({ intermediates: true });
  const file = new File(shared(), name);
  file.create();
  file.write(withBom(text));
  await Sharing.shareAsync(file.uri, { mimeType, UTI: 'public.comma-separated-values-text', dialogTitle: name });
}
