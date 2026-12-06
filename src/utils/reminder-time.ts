/**
 * Shared wording for reminder timestamps.
 *
 * Pure functions so the reminder center, the desktop card, the editor chip and
 * the dialog all describe the same instant the same way.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `还有 3 小时` / `已逾期 2 天` for a Unix-seconds timestamp. */
export function formatRelativeTime(targetSeconds: number, nowMs = Date.now()): string {
  const diff = targetSeconds * 1000 - nowMs;
  const abs = Math.abs(diff);

  if (abs < MINUTE) {
    return diff >= 0 ? '还有不到 1 分钟' : '已逾期不到 1 分钟';
  }

  let amount: string;
  if (abs < HOUR) {
    amount = `${Math.floor(abs / MINUTE)} 分钟`;
  } else if (abs < DAY) {
    amount = `${Math.floor(abs / HOUR)} 小时`;
  } else {
    amount = `${Math.floor(abs / DAY)} 天`;
  }

  return diff >= 0 ? `还有 ${amount}` : `已逾期 ${amount}`;
}

/** Drops the current year from `YYYY-MM-DD HH:mm` for compact surfaces. */
export function formatShortDue(dueText: string, now = new Date()): string {
  const [date, time] = dueText.split(' ');
  if (!date) return dueText;
  const prefix = `${now.getFullYear()}-`;
  return date.startsWith(prefix) ? `${date.slice(5)}${time ? ` ${time}` : ''}` : dueText;
}

/** `15:30` in local time. */
export function formatClock(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local `YYYY-MM-DD HH:mm` used by `@提醒(...)`. */
export function formatReminderValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** `datetime-local` / ISO-ish → reminder marker value. */
export function toReminderValue(input: string): string {
  return input.trim().replace('T', ' ').replace(/：/g, ':');
}

function roundToFiveMinutes(date: Date): Date {
  const next = new Date(date);
  next.setSeconds(0, 0);
  next.setMinutes(Math.ceil(next.getMinutes() / 5) * 5);
  return next;
}

function atHour(base: Date, hour: number, minute = 0): Date {
  const next = new Date(base);
  next.setHours(hour, minute, 0, 0);
  return next;
}

function parseClock(raw: string | undefined, fallbackHour: number, fallbackMinute = 0): {
  hour: number;
  minute: number;
} {
  if (!raw) return { hour: fallbackHour, minute: fallbackMinute };
  const normalized = raw.replace('：', ':').trim();
  const match = normalized.match(/^(\d{1,2})(?::(\d{2}))?$/);
  if (!match) return { hour: fallbackHour, minute: fallbackMinute };
  const hour = Number(match[1]);
  const minute = match[2] !== undefined ? Number(match[2]) : fallbackMinute;
  if (hour > 23 || minute > 59) return { hour: fallbackHour, minute: fallbackMinute };
  return { hour, minute };
}

const WEEKDAY: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

/**
 * Parses casual Chinese / numeric time phrases into a local Date.
 *
 * Returns `null` when nothing useful can be read — the caller keeps the
 * previous value instead of silently jumping to a wrong day.
 */
export function parseNaturalReminder(input: string, now = new Date()): Date | null {
  const text = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!text) return null;

  // Absolute: 2026-12-05 09:00 / 2026/12/05T09:00 / 12-05 15:30
  const absolute = text.match(
    /^(?:(\d{4})[-/])?(\d{1,2})[-/](\d{1,2})(?:[t\s]+(\d{1,2})[:：](\d{2}))?$/,
  );
  if (absolute) {
    const year = absolute[1] ? Number(absolute[1]) : now.getFullYear();
    const month = Number(absolute[2]);
    const day = Number(absolute[3]);
    const hour = absolute[4] !== undefined ? Number(absolute[4]) : 9;
    const minute = absolute[5] !== undefined ? Number(absolute[5]) : 0;
    const due = new Date(year, month - 1, day, hour, minute, 0, 0);
    if (
      due.getFullYear() === year &&
      due.getMonth() === month - 1 &&
      due.getDate() === day &&
      due.getHours() === hour &&
      due.getMinutes() === minute
    ) {
      return due;
    }
    return null;
  }

  // Relative: 1小时后 / 30分钟后 / 2天后 / 3h / 45m
  const relative = text.match(
    /^(?:(\d+)\s*(?:天|d)\s*)?(?:(\d+)\s*(?:小时|钟头|h)\s*)?(?:(\d+)\s*(?:分钟|分|m)\s*)?(?:后|以后)?$/,
  );
  if (
    relative &&
    (relative[1] || relative[2] || relative[3]) &&
    /后|以后|分钟|分|小时|钟头|天|[dhm]/.test(text)
  ) {
    const due = new Date(now);
    if (relative[1]) due.setDate(due.getDate() + Number(relative[1]));
    if (relative[2]) due.setHours(due.getHours() + Number(relative[2]));
    if (relative[3]) due.setMinutes(due.getMinutes() + Number(relative[3]));
    return roundToFiveMinutes(due);
  }

  let base = new Date(now);
  let matched = false;

  if (/^今天/.test(text) || text === '今晚' || text === '傍晚' || text === '下午') {
    matched = true;
  } else if (/^明天/.test(text)) {
    base.setDate(base.getDate() + 1);
    matched = true;
  } else if (/^后天/.test(text)) {
    base.setDate(base.getDate() + 2);
    matched = true;
  } else {
    const week = text.match(/^(下)?周([日天一二三四五六])/);
    if (week) {
      const target = WEEKDAY[week[2]];
      const nextWeek = Boolean(week[1]);
      if (nextWeek) {
        // Jump to next week's Monday, then offset to the requested weekday.
        const day = base.getDay();
        const toNextMonday = day === 0 ? 1 : 8 - day;
        base.setDate(base.getDate() + toNextMonday);
        if (target === 0) base.setDate(base.getDate() + 6);
        else base.setDate(base.getDate() + (target - 1));
      } else {
        let delta = (target - base.getDay() + 7) % 7;
        if (delta === 0) delta = 7;
        base.setDate(base.getDate() + delta);
      }
      matched = true;
    }
  }

  if (!matched) return null;

  if (/今晚|晚上/.test(text)) {
    return atHour(base, 20, 0);
  }
  if (/傍晚/.test(text)) {
    return atHour(base, 18, 0);
  }
  if (/下午/.test(text) && !/\d/.test(text)) {
    return atHour(base, 15, 0);
  }
  if (/早上|早晨|上午/.test(text) && !/\d/.test(text)) {
    return atHour(base, 9, 0);
  }
  if (/中午/.test(text) && !/\d/.test(text)) {
    return atHour(base, 12, 0);
  }

  const clock = text.match(/(\d{1,2})[:：](\d{2})/);
  if (clock) {
    const { hour, minute } = parseClock(`${clock[1]}:${clock[2]}`, 9, 0);
    return atHour(base, hour, minute);
  }
  const hourOnly = text.match(/(\d{1,2})\s*点/);
  if (hourOnly) {
    let hour = Number(hourOnly[1]);
    if (/下午|晚上|今晚/.test(text) && hour < 12) hour += 12;
    if (hour > 23) return null;
    return atHour(base, hour, 0);
  }

  // Bare "明天" / "下周一" → 09:00
  return atHour(base, 9, 0);
}

/** Preset builders shared by the popover and the reminder center. */
export function reminderPresets(now = new Date()): { label: string; date: Date }[] {
  const inOneHour = roundToFiveMinutes(new Date(now.getTime() + HOUR));
  const thisEvening = atHour(now, 20, 0);
  if (thisEvening.getTime() <= now.getTime()) thisEvening.setDate(thisEvening.getDate() + 1);

  const tomorrowMorning = atHour(now, 9, 0);
  tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);

  const nextMonday = new Date(now);
  const days = (8 - nextMonday.getDay()) % 7 || 7;
  nextMonday.setDate(nextMonday.getDate() + days);
  nextMonday.setHours(9, 0, 0, 0);

  return [
    { label: '1 小时后', date: inOneHour },
    { label: '今晚 20:00', date: thisEvening },
    { label: '明天 09:00', date: tomorrowMorning },
    { label: '下周一 09:00', date: nextMonday },
  ];
}
