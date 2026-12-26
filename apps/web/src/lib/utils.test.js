import { describe, it, expect } from 'vitest';
import {
  cn, toDate, formatDateTime, formatDate, formatTime, formatNumber, formatBytes, formatDuration,
  formatDelay, initials, avatarColor, getErrorMessage, parseEmailList, isValidEmail, pluralize, clamp,
  toDateTimeLocal, titleCase, truncate, timezoneLabel, htmlToText, minutesToTimeInput,
  timeInputToMinutes, toZonedDateTimeLocal, greetingForNow, newIdempotencyKey,
  ALLOWED_ATTACHMENT_TYPES, browserTimezone,
} from './utils.js';

describe('class and date helpers', () => {
  it('cn merges conditional classes and resolves Tailwind conflicts', () => {
    expect(cn('px-2 py-1', false && 'hidden', ['text-sm', null], 'px-4')).toBe('py-1 text-sm px-4');
    expect(cn()).toBe('');
  });

  it('toDate accepts ISO strings, dates and timestamps, and rejects junk', () => {
    expect(toDate(null)).toBeNull();
    expect(toDate('')).toBeNull();
    expect(toDate('not-a-date')).toBeNull();
    expect(toDate(new Date('invalid'))).toBeNull();
    const iso = '2026-03-15T10:30:00.000Z';
    expect(toDate(iso).toISOString()).toBe(iso);
    expect(toDate(Date.parse(iso)).toISOString()).toBe(iso);
    expect(toDate(new Date(iso)).toISOString()).toBe(iso);
  });

  it('formats invalid dates as an em dash', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDate('nonsense')).toBe('—');
    expect(formatTime(undefined)).toBe('—');
    expect(formatDate('2026-03-15', 'yyyy-MM-dd')).toBe('2026-03-15');
  });

  it('formatNumber localises values and treats junk as zero', () => {
    expect(formatNumber(1234567)).toBe('1,234,567');
    expect(formatNumber('42')).toBe('42');
    expect(formatNumber(undefined)).toBe('0');
    expect(formatNumber('abc')).toBe('0');
  });
});

describe('size, duration and delay formatting', () => {
  it('formatBytes steps through B, KB, MB and GB', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10 * 1024)).toBe('10 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB');
    expect(formatBytes(undefined)).toBe('0 B');
  });

  it('formatDuration scales from milliseconds to hours', () => {
    expect(formatDuration(undefined)).toBe('—');
    expect(formatDuration(-5)).toBe('—');
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(450.4)).toBe('450ms');
    expect(formatDuration(1500)).toBe('1.5s');
    expect(formatDuration(15000)).toBe('15s');
    expect(formatDuration(90000)).toBe('1m 30s');
    expect(formatDuration(3900000)).toBe('1h 5m');
  });

  it('formatDelay describes follow-up waits in human units', () => {
    expect(formatDelay(0)).toBe('Immediately');
    expect(formatDelay(undefined)).toBe('Immediately');
    expect(formatDelay(45)).toBe('45 min');
    expect(formatDelay(60)).toBe('1 hour');
    expect(formatDelay(120)).toBe('2 hours');
    expect(formatDelay(90)).toBe('1.5 hours');
    expect(formatDelay(1440)).toBe('1 day');
    expect(formatDelay(2880)).toBe('2 days');
    expect(formatDelay(1500)).toBe('1d 1h');
    expect(formatDelay(4320)).toBe('3 days');
  });
});

describe('people, text and list helpers', () => {
  it('initials handles one-word, multi-word and empty names', () => {
    expect(initials('Ava Chen')).toBe('AC');
    expect(initials('Priya')).toBe('PR');
    expect(initials('ana maria lopez')).toBe('AL');
    expect(initials('jean-luc picard')).toBe('JP');
    expect(initials('')).toBe('?');
    expect(initials(null, 'x')).toBe('X');
    expect(initials(undefined, 'ab')).toBe('AB');
  });

  it('avatarColor is deterministic for a seed', () => {
    expect(avatarColor('ava@example.com')).toBe(avatarColor('ava@example.com'));
    expect(avatarColor('')).toMatch(/^bg-/);
    expect(avatarColor('someone-else')).toMatch(/^bg-/);
  });

  it('titleCase turns snake_case and kebab-case into words', () => {
    expect(titleCase('follow_up_sequences')).toBe('Follow Up Sequences');
    expect(titleCase('invoices-paused')).toBe('Invoices Paused');
    expect(titleCase('')).toBe('');
  });

  it('truncate shortens only long text and adds an ellipsis', () => {
    expect(truncate('short', 10)).toBe('short');
    expect(truncate('abcdefghij', 10)).toBe('abcdefghij');
    expect(truncate('abcdefghijk', 10)).toBe('abcdefghi…');
    expect(truncate(null, 5)).toBe('');
    expect(truncate('hello world', 8)).toBe('hello w…');
  });

  it('pluralize shows a localised count with the correct noun form', () => {
    expect(pluralize(1, 'contact')).toBe('1 contact');
    expect(pluralize(0, 'contact')).toBe('0 contacts');
    expect(pluralize(1500, 'email')).toBe('1,500 emails');
    expect(pluralize(2, 'reply', 'replies')).toBe('2 replies');
    expect(pluralize(1, 'reply', 'replies')).toBe('1 reply');
  });

  it('clamp keeps values inside the range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(99, 0, 10)).toBe(10);
  });

  it('parseEmailList splits, lowercases, trims and deduplicates addresses', () => {
    expect(parseEmailList('Ava@Example.com, ben@example.com; AVA@example.com\nCARL@example.com')).toEqual([
      'ava@example.com', 'ben@example.com', 'carl@example.com',
    ]);
    expect(parseEmailList('   ')).toEqual([]);
    expect(parseEmailList('one@x.io two@x.io')).toEqual(['one@x.io', 'two@x.io']);
    expect(parseEmailList(null)).toEqual([]);
  });

  it('isValidEmail checks for a basic address shape', () => {
    expect(isValidEmail('ava@example.com')).toBe(true);
    expect(isValidEmail(' ava@example.com ')).toBe(true);
    expect(isValidEmail('ava@example')).toBe(false);
    expect(isValidEmail('ava example.com')).toBe(false);
    expect(isValidEmail('@example.com')).toBe(false);
    expect(isValidEmail('')).toBe(false);
    expect(isValidEmail(null)).toBe(false);
  });

  it('getErrorMessage prefers structured details, then message, then fallback', () => {
    expect(getErrorMessage(null, 'Fallback')).toBe('Fallback');
    expect(getErrorMessage('Plain failure')).toBe('Plain failure');
    expect(getErrorMessage({ message: 'Server said no' })).toBe('Server said no');
    expect(getErrorMessage({ message: 'Validation failed', details: [{ message: 'Email is required' }] })).toBe('Email is required');
    expect(getErrorMessage({ details: [] }, 'Fallback')).toBe('Fallback');
    expect(getErrorMessage({}, 'Fallback')).toBe('Fallback');
  });

  it('timezoneLabel simplifies IANA names', () => {
    expect(timezoneLabel('America/New_York')).toBe('America/New York');
    expect(timezoneLabel('Asia/Kolkata')).toBe('Asia/Kolkata');
    expect(timezoneLabel(undefined)).toBe('UTC');
    expect(browserTimezone().length).toBeGreaterThan(0);
  });
});

describe('scheduling helpers', () => {
  it('minutesToTimeInput and timeInputToMinutes round-trip', () => {
    expect(minutesToTimeInput(0)).toBe('00:00');
    expect(minutesToTimeInput(9 * 60 + 5)).toBe('09:05');
    expect(minutesToTimeInput(22 * 60)).toBe('22:00');
    expect(minutesToTimeInput(24 * 60 + 30)).toBe('00:30');
    expect(minutesToTimeInput(null)).toBe('');
    expect(minutesToTimeInput('abc')).toBe('');

    expect(timeInputToMinutes('09:05')).toBe(545);
    expect(timeInputToMinutes('22:00')).toBe(1320);
    expect(timeInputToMinutes('00:00')).toBe(0);
    expect(timeInputToMinutes('')).toBeNull();
    expect(timeInputToMinutes(null)).toBeNull();
    expect(timeInputToMinutes('nope')).toBeNull();
  });

  it('toDateTimeLocal renders a local datetime-local value', () => {
    const date = new Date(2026, 2, 5, 7, 4);
    expect(toDateTimeLocal(date)).toBe('2026-03-05T07:04');
    expect(toDateTimeLocal('2026-03-05T07:04:00')).toBe('2026-03-05T07:04');
  });

  it('toZonedDateTimeLocal converts an instant into the wall-clock time of a timezone', () => {
    const instant = '2026-06-15T12:30:00.000Z';
    expect(toZonedDateTimeLocal(instant, 'UTC')).toBe('2026-06-15T12:30');
    expect(toZonedDateTimeLocal(instant, 'Asia/Kolkata')).toBe('2026-06-15T18:00');
    expect(toZonedDateTimeLocal(instant, 'America/New_York')).toBe('2026-06-15T08:30');
    expect(toZonedDateTimeLocal(null, 'UTC')).toBe('');
    // Invalid timezone falls back to local formatting rather than throwing.
    expect(toZonedDateTimeLocal(instant, 'Not/AZone')).toBe(toDateTimeLocal(new Date(instant)));
  });

  it('greetingForNow changes with the time of day', () => {
    const at = (h) => { const d = new Date(2026, 0, 1, h, 0, 0); return greetingForNow(d); };
    expect(at(2)).toBe('Good evening');
    expect(at(5)).toBe('Good morning');
    expect(at(11)).toBe('Good morning');
    expect(at(12)).toBe('Good afternoon');
    expect(at(16)).toBe('Good afternoon');
    expect(at(17)).toBe('Good evening');
    expect(at(23)).toBe('Good evening');
  });

  it('newIdempotencyKey produces unique prefixed keys', () => {
    const a = newIdempotencyKey('send');
    const b = newIdempotencyKey('send');
    expect(a).toMatch(/^send-/);
    expect(b).toMatch(/^send-/);
    expect(a).not.toBe(b);
    expect(newIdempotencyKey()).toMatch(/^web-/);
  });
});

describe('HTML helpers and attachment types', () => {
  it('htmlToText strips tags and normalises whitespace', () => {
    expect(htmlToText('<p>Hello <strong>there</strong> <em>friend</em></p>')).toBe('Hello there friend');
    expect(htmlToText('<p>a &amp; b</p>')).toBe('a & b');
    expect(htmlToText('line one\nline two')).toBe('line one line two');
    expect(htmlToText('')).toBe('');
    expect(htmlToText(null)).toBe('');
  });

  it('advertises only safe attachment MIME types', () => {
    expect(ALLOWED_ATTACHMENT_TYPES).toContain('application/pdf');
    expect(ALLOWED_ATTACHMENT_TYPES).toContain('image/png');
    expect(ALLOWED_ATTACHMENT_TYPES).not.toContain('application/x-msdownload');
    expect(ALLOWED_ATTACHMENT_TYPES).not.toContain('text/html');
  });
});
