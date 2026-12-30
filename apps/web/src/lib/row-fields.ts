/** Display defaults for legacy card, mistake and question rows. */
export function rowStr(row: Record<string, unknown>, key: string, fallback = ''): string {
  const value = row[key];
  return typeof value === 'string' ? value : fallback;
}

export function rowNum(row: Record<string, unknown>, key: string, fallback: number): number {
  const value = row[key];
  return typeof value === 'number' ? value : fallback;
}
