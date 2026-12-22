/** The browser's version of sharing a file: it downloads. */

import { withBom } from './bom';

/** Nothing to clear: a browser keeps its downloads itself. */
export function clearSharedFiles(): void {}

export async function shareTextFile(name: string, text: string, mimeType = 'text/csv'): Promise<void> {
  const url = URL.createObjectURL(new Blob([withBom(text)], { type: `${mimeType};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // After the click has been taken up: revoking at once cancels it in Safari.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
