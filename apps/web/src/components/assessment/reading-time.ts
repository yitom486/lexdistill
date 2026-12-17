// Round the boundary up so a minute-only label never recommends starting too soon.
export function formatCheckTime(iso: string) {
  const minute = 60_000;
  return new Date(Math.ceil(Date.parse(iso) / minute) * minute)
    .toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
}
