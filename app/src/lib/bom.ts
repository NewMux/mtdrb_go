/**
 * Puts the byte-order mark back on a spreadsheet file.
 *
 * The server sends one, because Excel reads a CSV without it in the machine's
 * old code page and turns Arabic names into symbols. But reading a response as
 * text strips it, as the fetch standard says it must.
 */
export function withBom(text: string): string {
  return text.startsWith('\uFEFF') ? text : `\uFEFF${text}`;
}
