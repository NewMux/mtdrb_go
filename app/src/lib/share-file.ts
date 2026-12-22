/** Hands a text file to the system's share sheet: Files, Mail, a spreadsheet. */

import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { withBom } from './bom';

export async function shareTextFile(name: string, text: string, mimeType = 'text/csv'): Promise<void> {
  // The cache, not documents: the app keeps no copy of the books. The system
  // clears it, and the next export of the same period overwrites this one.
  const file = new File(Paths.cache, name);
  if (file.exists) file.delete();
  file.create();
  file.write(withBom(text));
  await Sharing.shareAsync(file.uri, { mimeType, UTI: 'public.comma-separated-values-text', dialogTitle: name });
}
