import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  formatScheduledDateTime,
  getDefaultScheduleInputs,
  localDateTimeToUtcIso,
  utcIsoToLocalInputs,
  validateScheduledPublishTime,
} from '../src/utils/scheduleTimezone.ts';

test('defaults to Asia/Kolkata (IST) and converts IST local date/time accurately to UTC', () => {
  assert.equal(DEFAULT_SCHEDULE_TIMEZONE, 'Asia/Kolkata');

  // 15 Feb 2026, 07:30 PM IST (UTC+05:30) == 14:00:00.000Z
  const utcIso = localDateTimeToUtcIso('2026-02-15', '19:30', 'Asia/Kolkata');
  assert.equal(utcIso, '2026-02-15T14:00:00.000Z');

  const roundTrip = utcIsoToLocalInputs(utcIso, 'Asia/Kolkata');
  assert.deepEqual(roundTrip, {date: '2026-02-15', time: '19:30'});

  const formatted = formatScheduledDateTime(utcIso, 'Asia/Kolkata');
  assert.match(formatted, /15 Feb 2026/);
  assert.match(formatted, /07:30 PM/);
  assert.match(formatted, /\(IST\)/);
});

test('handles DST timezone transitions accurately for America/New_York', () => {
  // Winter (EST = UTC-5)
  const estIso = localDateTimeToUtcIso('2026-01-15', '10:00', 'America/New_York');
  assert.equal(estIso, '2026-01-15T15:00:00.000Z');

  // Summer (EDT = UTC-4)
  const edtIso = localDateTimeToUtcIso('2026-07-15', '10:00', 'America/New_York');
  assert.equal(edtIso, '2026-07-15T14:00:00.000Z');

  // Spring forward gap (2026-03-08 02:30 does not exist in America/New_York)
  assert.throws(
    () => localDateTimeToUtcIso('2026-03-08', '02:30', 'America/New_York'),
    /Daylight Saving Time/
  );
});

test('rejects invalid calendar dates and unknown timezones', () => {
  assert.throws(
    () => localDateTimeToUtcIso('2026-02-30', '10:00', 'Asia/Kolkata'),
    /Invalid calendar/
  );
  assert.throws(
    () => localDateTimeToUtcIso('2026-02-15', '10:00', 'Mars/Olympus'),
    /Unsupported time zone/
  );
});

test('validates schedule lead times for YouTube-only vs Facebook native scheduling window', () => {
  const nowMs = Date.parse('2026-02-15T10:00:00.000Z');

  // Past time fails
  const pastRes = validateScheduledPublishTime('2026-02-15T09:59:00.000Z', {nowMs});
  assert.equal(pastRes.valid, false);

  // 5 minutes ahead works for YouTube-only, fails for Facebook (>10 min required)
  const fiveMinIso = '2026-02-15T10:05:00.000Z';
  assert.equal(
    validateScheduledPublishTime(fiveMinIso, {nowMs, hasYouTube: true}).valid,
    true
  );
  assert.equal(
    validateScheduledPublishTime(fiveMinIso, {nowMs, hasFacebook: true}).valid,
    false
  );

  // 15 minutes ahead succeeds for Facebook
  const fifteenMinIso = '2026-02-15T10:15:00.000Z';
  assert.equal(
    validateScheduledPublishTime(fifteenMinIso, {nowMs, hasFacebook: true}).valid,
    true
  );

  // 31 days ahead fails Facebook 29-day window
  const thirtyOneDaysIso = new Date(nowMs + 31 * 24 * 60 * 60 * 1000).toISOString();
  assert.equal(
    validateScheduledPublishTime(thirtyOneDaysIso, {nowMs, hasFacebook: true}).valid,
    false
  );

  // Instagram warning included without failing validation
  const igRes = validateScheduledPublishTime(fifteenMinIso, {
    nowMs,
    hasInstagram: true,
  });
  assert.equal(igRes.valid, true);
  assert.equal(igRes.warnings.length, 1);
});

test('getDefaultScheduleInputs produces valid future date/time in requested timezone', () => {
  const nowMs = Date.parse('2026-02-15T10:00:00.000Z');
  const defaults = getDefaultScheduleInputs('Asia/Kolkata', 60, nowMs);
  assert.equal(defaults.timeZone, 'Asia/Kolkata');
  // 10:00Z + 60m = 11:00Z = 16:30 IST
  assert.deepEqual(defaults, {
    date: '2026-02-15',
    time: '16:30',
    timeZone: 'Asia/Kolkata',
  });
});
