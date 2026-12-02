import type { DiscussionFeedRow } from '../data/cloud/discussions';

/** Calendar arithmetic uses the device zone, including DST; never slice UTC dates. */
export function discussionLocalDate(instant: string | Date): string {
  const date = new Date(instant);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-');
}
export function discussionDateLabel(key: string, now = new Date()): string {
  if (key === discussionLocalDate(now)) return 'Сегодня';
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  if (key === discussionLocalDate(yesterday)) return 'Вчера';
  return new Date(key + 'T12:00:00').toLocaleDateString('ru-RU');
}
export function sortDiscussionFeed<T extends DiscussionFeedRow>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => (b.latest?.createdAt ?? '').localeCompare(a.latest?.createdAt ?? '')
    || a.thread.id.localeCompare(b.thread.id));
}
export function groupDiscussionFeed<T extends DiscussionFeedRow>(rows: readonly T[]): Array<{ date: string; rows: T[] }> {
  const groups = new Map<string, T[]>();
  for (const row of sortDiscussionFeed(rows)) {
    const date = row.latest ? discussionLocalDate(row.latest.createdAt) : '';
    const group = groups.get(date) ?? []; group.push(row); groups.set(date, group);
  }
  return [...groups].map(([date, rows]) => ({ date, rows }));
}

const shortWeekdays = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'] as const;
const shortMonths = ['янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.', 'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'] as const;

/** Compact last-message time in the device calendar (Monday–Sunday). */
export function discussionMessageDateLabel(instant: string, now = new Date()): string {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return '';
  const day = discussionLocalDate(date);
  const today = discussionLocalDate(now);
  const twoDigits = (value: number) => String(value).padStart(2, '0');
  if (day === today) return twoDigits(date.getHours()) + ':' + twoDigits(date.getMinutes());
  const monday = new Date(now);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
  if (day >= discussionLocalDate(monday) && day < today) return shortWeekdays[date.getDay()] ?? '';
  return twoDigits(date.getDate()) + ' ' + shortMonths[date.getMonth()];
}
