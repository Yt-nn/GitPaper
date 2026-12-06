import { describe, expect, it } from 'vitest';
import {
  formatRelativeTime,
  formatReminderValue,
  formatShortDue,
  parseNaturalReminder,
} from '../src/utils/reminder-time';

const now = new Date('2026-12-05T09:00:00').getTime();
const nowDate = new Date('2026-12-05T09:00:00');

describe('formatRelativeTime', () => {
  it('rounds down so a reminder never looks later than it is', () => {
    expect(formatRelativeTime(now / 1000 + 3 * 3600 + 59 * 60, now)).toBe('还有 3 小时');
    expect(formatRelativeTime(now / 1000 - 2 * 86400 - 3600, now)).toBe('已逾期 2 天');
  });

  it('describes the first minute without a zero unit', () => {
    expect(formatRelativeTime(now / 1000 + 30, now)).toBe('还有不到 1 分钟');
    expect(formatRelativeTime(now / 1000 - 30, now)).toBe('已逾期不到 1 分钟');
  });
});

describe('formatShortDue', () => {
  it('drops the current year', () => {
    expect(formatShortDue('2026-12-05 09:00', new Date('2026-12-06T00:00:00'))).toBe(
      '12-05 09:00',
    );
  });

  it('keeps other years intact', () => {
    expect(formatShortDue('2027-01-01 09:00', new Date('2026-12-06T00:00:00'))).toBe(
      '2027-01-01 09:00',
    );
  });
});

describe('parseNaturalReminder', () => {
  it('parses relative phrases', () => {
    expect(formatReminderValue(parseNaturalReminder('1小时后', nowDate)!)).toBe(
      '2026-12-05 10:00',
    );
    expect(formatReminderValue(parseNaturalReminder('30分钟后', nowDate)!)).toBe(
      '2026-12-05 09:30',
    );
  });

  it('parses tomorrow / weekday shortcuts', () => {
    expect(formatReminderValue(parseNaturalReminder('明天', nowDate)!)).toBe('2026-12-06 09:00');
    expect(formatReminderValue(parseNaturalReminder('明天 15:30', nowDate)!)).toBe(
      '2026-12-06 15:30',
    );
    // 2026-12-05 is Saturday → 下周一 = 2026-12-07
    expect(formatReminderValue(parseNaturalReminder('下周一', nowDate)!)).toBe(
      '2026-12-07 09:00',
    );
  });

  it('parses absolute timestamps', () => {
    expect(formatReminderValue(parseNaturalReminder('2026-12-08 18:00', nowDate)!)).toBe(
      '2026-12-08 18:00',
    );
  });

  it('rejects garbage', () => {
    expect(parseNaturalReminder('随便写点', nowDate)).toBeNull();
  });
});
