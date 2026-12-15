/** Minimal RFC 4180 writer for generated files: quotes fields containing , " or line breaks. */
export function csvField(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function csvLine(values: (string | number)[]): string {
  return values.map(csvField).join(',');
}
