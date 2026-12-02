import { describe, expect, it } from 'vitest';
import type { DiscussionFeedRow } from '../data/cloud/discussions';
import { thread, message } from './discussion-fixture.test-support';
import { discussionDateLabel, discussionLocalDate, discussionMessageDateLabel, groupDiscussionFeed } from './feed-presentation';

function row(id: string, createdAt: string | null): DiscussionFeedRow {
  return { thread: { ...thread, id }, latest: createdAt ? { ...message(id), createdAt } : null, unread: 0, hasAttachments: false };
}
describe('local calendar sections', () => {
  it('sorts by actual message time, with stable thread tie-break, without inventing a date for empty conversations', () => {
    const now = new Date(2026, 10, 7, 0, 1), yesterday = new Date(2026, 10, 6, 23, 59);
    const groups = groupDiscussionFeed([row('empty', null), row('z', now.toISOString()), row('older', yesterday.toISOString()), row('a', now.toISOString())]);
    expect(groups.map(group => group.date)).toEqual(['2026-11-07', '2026-11-06', '']);
    expect(groups[0].rows.map(row => row.thread.id)).toEqual(['a', 'z']);
    expect(discussionDateLabel(groups[0].date, now)).toBe('Сегодня');
    expect(discussionDateLabel(groups[1].date, now)).toBe('Вчера');
  });
  it('uses local components even when the UTC calendar date differs, across month/year rollover', () => {
    const local = new Date(2027, 0, 1, 0, 1);
    expect(discussionLocalDate(local.toISOString())).toBe('2027-01-01');
    expect(discussionDateLabel('2026-12-31', local)).toBe('Вчера');
    expect(discussionLocalDate(new Date(2026, 2, 29, 23, 59))).toBe('2026-03-29');
  });
});

describe('compact last-message labels in Coach groups', () => {
  const local = (year: number, month: number, day: number, hour = 10, minute = 5) =>
    new Date(year, month - 1, day, hour, minute).toISOString();

  it('uses the device clock today, Monday–Sunday weekdays, then zero-padded date', () => {
    const now = new Date(2026, 11, 6, 18);
    expect(discussionMessageDateLabel(local(2026, 12, 6, 0, 3), now)).toBe('00:03');
    const weekdays = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
    weekdays.forEach((label, index) => {
      expect(discussionMessageDateLabel(local(2026, 11 + (index > 0 ? 1 : 0), index === 0 ? 30 : index), now)).toBe(label);
    });
    expect(discussionMessageDateLabel(local(2026, 11, 29), now)).toBe('29 нояб.');
    expect(discussionMessageDateLabel(local(2026, 1, 2), now)).toBe('02 янв.');
    expect(discussionMessageDateLabel(local(2026, 12, 2), new Date(2026, 11, 14))).toBe('02 дек.');
  });

  it('uses Monday boundaries even across a new year and local midnight', () => {
    expect(discussionMessageDateLabel(local(2026, 12, 31, 23, 59), new Date(2027, 0, 1, 0, 1))).toBe('чт');
    expect(discussionMessageDateLabel(local(2027, 1, 3, 23, 59), new Date(2027, 0, 4, 0, 1))).toBe('03 янв.');
    expect(discussionMessageDateLabel(local(2026, 12, 6), new Date(2026, 11, 12))).toBe('06 дек.');
    expect(discussionMessageDateLabel(local(2026, 12, 6), new Date(2026, 11, 7))).toBe('06 дек.');
    expect(discussionMessageDateLabel('invalid', new Date(2027, 0, 1))).toBe('');
  });
});
