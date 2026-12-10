export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Kolkata';

export interface SupportedTimezoneOption {
  value: string;
  label: string;
  shortLabel: string;
}

export const SUPPORTED_TIMEZONES: SupportedTimezoneOption[] = [
  {value: 'Asia/Kolkata', label: 'Asia/Kolkata (IST)', shortLabel: 'IST'},
  {value: 'UTC', label: 'UTC (Coordinated Universal Time)', shortLabel: 'UTC'},
  {value: 'Asia/Dubai', label: 'Asia/Dubai (GST)', shortLabel: 'GST'},
  {value: 'Asia/Singapore', label: 'Asia/Singapore (SGT)', shortLabel: 'SGT'},
  {value: 'Asia/Tokyo', label: 'Asia/Tokyo (JST)', shortLabel: 'JST'},
  {value: 'Europe/London', label: 'Europe/London (GMT/BST)', shortLabel: 'UK'},
  {value: 'Europe/Berlin', label: 'Europe/Berlin (CET/CEST)', shortLabel: 'CET'},
  {value: 'America/New_York', label: 'America/New_York (ET)', shortLabel: 'ET'},
  {value: 'America/Chicago', label: 'America/Chicago (CT)', shortLabel: 'CT'},
  {value: 'America/Los_Angeles', label: 'America/Los_Angeles (PT)', shortLabel: 'PT'},
  {value: 'Australia/Sydney', label: 'Australia/Sydney (AEST/AEDT)', shortLabel: 'AET'},
];

const TEN_MINUTES_MS = 10 * 60 * 1000;
const TWO_MINUTES_MS = 2 * 60 * 1000;
const FACEBOOK_MAX_WINDOW_MS = 29 * 24 * 60 * 60 * 1000;

export function isValidIanaTimezone(timeZone: string): boolean {
  if (!timeZone || typeof timeZone !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', {timeZone});
    return true;
  } catch {
    return false;
  }
}

function getZonedDateParts(epochMs: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(new Date(epochMs));
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }

  const rawHour = Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function getZonedPartsAsUtcMs(epochMs: number, timeZone: string): number {
  const parts = getZonedDateParts(epochMs, timeZone);
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
}

export function localDateTimeToUtcIso(
  dateStr: string,
  timeStr: string,
  timeZone: string = DEFAULT_SCHEDULE_TIMEZONE
): string {
  if (!isValidIanaTimezone(timeZone)) {
    throw new Error(`Unsupported time zone: ${timeZone}`);
  }

  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!dateMatch) {
    throw new Error('Invalid date format. Expected YYYY-MM-DD.');
  }

  const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(timeStr.trim());
  if (!timeMatch) {
    throw new Error('Invalid time format. Expected HH:mm.');
  }

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] ?? '0');

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error('Invalid calendar date.');
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw new Error('Invalid clock time.');
  }

  const guessMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const checkDate = new Date(guessMs);
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    throw new Error('Invalid calendar day for the selected month.');
  }

  const offset1 = getZonedPartsAsUtcMs(guessMs, timeZone) - guessMs;
  const candidate1 = guessMs - offset1;
  const offset2 = getZonedPartsAsUtcMs(candidate1, timeZone) - candidate1;
  const candidate2 = guessMs - offset2;

  if (getZonedPartsAsUtcMs(candidate2, timeZone) !== guessMs) {
    throw new Error(
      'Selected local time falls inside a Daylight Saving Time gap in this time zone.'
    );
  }

  return new Date(candidate2).toISOString();
}

export function utcIsoToLocalInputs(
  utcIso: string,
  timeZone: string = DEFAULT_SCHEDULE_TIMEZONE
): {date: string; time: string} {
  if (!isValidIanaTimezone(timeZone)) {
    throw new Error(`Unsupported time zone: ${timeZone}`);
  }
  const timestamp = Date.parse(utcIso);
  if (Number.isNaN(timestamp)) {
    throw new Error('Invalid UTC ISO timestamp.');
  }

  const parts = getZonedDateParts(timestamp, timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    time: `${pad(parts.hour)}:${pad(parts.minute)}`,
  };
}

export function getTimezoneShortLabel(timeZone: string): string {
  const known = SUPPORTED_TIMEZONES.find((tz) => tz.value === timeZone);
  if (known) return known.shortLabel;
  if (!isValidIanaTimezone(timeZone)) return timeZone;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'short',
  }).formatToParts(new Date());
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
}

export function formatScheduledDateTime(
  utcIso: string,
  timeZone: string = DEFAULT_SCHEDULE_TIMEZONE
): string {
  const timestamp = Date.parse(utcIso);
  if (Number.isNaN(timestamp)) return 'Invalid schedule time';

  const safeTz = isValidIanaTimezone(timeZone)
    ? timeZone
    : DEFAULT_SCHEDULE_TIMEZONE;

  const datePart = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(timestamp));

  const timePart = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(timestamp));

  return `${datePart}, ${timePart} (${getTimezoneShortLabel(safeTz)})`;
}

export interface ScheduleTimeValidationOptions {
  hasFacebook?: boolean;
  hasYouTube?: boolean;
  hasInstagram?: boolean;
  nowMs?: number;
}

export interface ScheduleTimeValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  leadMinutes: number | null;
}

export function validateScheduledPublishTime(
  utcIso: string,
  options: ScheduleTimeValidationOptions = {}
): ScheduleTimeValidationResult {
  const targetMs = Date.parse(utcIso);
  if (Number.isNaN(targetMs)) {
    return {
      valid: false,
      errors: ['Please select a valid scheduled date and time.'],
      warnings: [],
      leadMinutes: null,
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const diffMs = targetMs - nowMs;
  const leadMinutes = Math.floor(diffMs / 60000);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (diffMs <= 0) {
    errors.push('Scheduled date and time must be in the future.');
  } else if (options.hasFacebook) {
    if (diffMs <= TEN_MINUTES_MS) {
      errors.push(
        'Facebook requires scheduled videos and Reels to be at least 11 minutes in the future.'
      );
    }
    if (diffMs > FACEBOOK_MAX_WINDOW_MS) {
      errors.push(
        'Facebook native scheduling supports publish dates up to 29 days in the future.'
      );
    }
  } else if (diffMs < TWO_MINUTES_MS) {
    errors.push('Scheduled publish time must be at least 2 minutes in the future.');
  }

  if (options.hasInstagram && errors.length === 0) {
    warnings.push(
      'Instagram Reels does not support native API scheduling; JEENEX LIVE will schedule via backend automation when a public HTTPS video URL is supplied or save a reminder.'
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    leadMinutes,
  };
}

export function getDefaultScheduleInputs(
  timeZone: string = DEFAULT_SCHEDULE_TIMEZONE,
  leadMinutes: number = 60,
  nowMs: number = Date.now()
): {date: string; time: string; timeZone: string} {
  const safeTz = isValidIanaTimezone(timeZone)
    ? timeZone
    : DEFAULT_SCHEDULE_TIMEZONE;
  const targetIso = new Date(nowMs + leadMinutes * 60 * 1000).toISOString();
  const {date, time} = utcIsoToLocalInputs(targetIso, safeTz);
  return {date, time, timeZone: safeTz};
}
